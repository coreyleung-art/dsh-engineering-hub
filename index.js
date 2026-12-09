import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { atomicWrite } from './lib/atomic.js'
import { inspectBundle, preflightBundle, renderEngineeringInspect, renderEngineeringPreflight } from './lib/review.js'
import { runKicadDrc, renderDrc } from './lib/drc.js'
import { renderGerberSvg } from './lib/gerber-parse.js'
import { diffKicad, renderKicadDiff } from './lib/diff.js'
import { registerEngineeringSkill } from './lib/skill.js'

export const inject = ['designHub', 'tools']

const log = (...args) => console.warn('[engineering-hub]', ...args)

function projectDirOf(ctx, explicit) {
  if (typeof explicit === 'string' && explicit.trim() !== '') return resolve(explicit.trim())
  try {
    const agents = ctx.get('agents')
    const agent = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch { /* optional service */ }
  try {
    const directory = ctx.get('workingDirectory')
    if (directory && typeof directory.defaultDirectory === 'string' && directory.defaultDirectory !== '') return directory.defaultDirectory
  } catch { /* optional service */ }
  return process.cwd()
}

function toolDefinition(ctx) {
  return {
    name: 'engineering_inspect',
    description:
      'PCB / 电子设计审阅：读取 KiCad .kicad_pcb、BOM CSV、Gerber/Drill，统计板框/层/器件/走线/过孔/位号，解析 Gerber 几何并做交接预检/层预览。' +
      '可调用本机 kicad-cli 执行制造级 DRC；未安装引擎时明确报不可用。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['formats', 'inspect', 'preflight', 'preview', 'diff', 'drc'], description: '默认 inspect' },
        projectPath: { type: 'string', description: '可选：项目根目录；默认当前会话工作目录' },
        path: { type: 'string', description: 'PCB 文件、BOM CSV，或包含它们的目录' },
        comparePath: { type: 'string', description: 'diff 的第二版 .kicad_pcb 路径' },
        register: { type: 'boolean', description: 'inspect/preflight 后是否登记 JSON 报告到 designHub，默认 false' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value !== null && value !== undefined && Array.isArray(value.formats)) {
          return [{ type: 'text', text: value.formats.map((format) => '- ' + format).join('\n') }]
        }
        if (value !== null && value !== undefined && Array.isArray(value.findings)) return [{ type: 'text', text: renderEngineeringPreflight(value) }]
        if (value !== null && value !== undefined && value.preview !== undefined) {
          return [{ type: 'text', text: '# Gerber preview\n\n- `' + value.preview.relativePath + '`\n- layers: ' + value.preview.layers.join(', ') + '\n- bounds: ' + (value.preview.bounds ? value.preview.bounds.min.join(',') + ' → ' + value.preview.bounds.max.join(',') : 'unknown') + '\n- ' + String(value.preview.bytes) + ' bytes' }]
        }
        if (value !== null && value !== undefined && Array.isArray(value.violations)) return [{ type: 'text', text: renderDrc(value) }]
        if (value !== null && value !== undefined && value.diff !== undefined) return [{ type: 'text', text: renderKicadDiff(value) }]
        return [{ type: 'text', text: renderEngineeringInspect(value) }]
      },
    },
    async execute(args) {
      const options = args !== null && typeof args === 'object' ? args : {}
      const action = typeof options.action === 'string' ? options.action : 'inspect'
      try {
        if (action === 'formats') return { ok: true, formats: ['.kicad_pcb', '.csv (BOM)', '.gbr/.gtl/.gbl/.gts/.gbs/.gto/.gbo/.gko', '.drl/.xln'] }
        if (typeof options.path !== 'string' || options.path.trim() === '') return { ok: false, error: '需要 path（PCB/BOM/目录）。' }
        const projectDir = projectDirOf(ctx, options.projectPath)
        const target = isAbsolute(options.path) ? options.path : resolve(projectDir, options.path)
        if (action === 'drc') {
          const result = runKicadDrc(target, join(projectDir, '.engineering-hub', 'drc'))
          if (options.register === true && result.ok === true) {
            const registered = registerReport(ctx, projectDir, target, 'drc', result)
            if (registered !== undefined) result.artifact = registered.artifact
            if (registered !== undefined) result.run = registered.run
          }
          return result
        }
        if (action === 'diff') {
          if (typeof options.comparePath !== 'string' || options.comparePath.trim() === '') return { ok: false, error: 'diff 需要 comparePath（第二版 .kicad_pcb）。' }
          const compareTarget = isAbsolute(options.comparePath) ? options.comparePath : resolve(projectDir, options.comparePath)
          const oldBundle = inspectBundle(target)
          const newBundle = inspectBundle(compareTarget)
          if (oldBundle.ok !== true) return oldBundle
          if (newBundle.ok !== true) return newBundle
          if (oldBundle.bundle.board === undefined || newBundle.bundle.board === undefined) return { ok: false, error: 'diff 的两版都必须是 .kicad_pcb 文件。' }
          const result = diffKicad(oldBundle.bundle.board, newBundle.bundle.board)
          if (options.register === true) {
            const registered = registerReport(ctx, projectDir, target + ' → ' + compareTarget, 'diff', result)
            if (registered !== undefined) result.artifact = registered.artifact
            if (registered !== undefined) result.run = registered.run
          }
          return result
        }
        const inspected = inspectBundle(target)
        if (inspected.ok !== true) return inspected
        if (action === 'preview') {
          if (inspected.bundle.gerbers === undefined) return { ok: false, error: '没有 Gerber/Drill 文件可预览。' }
          const layers = inspected.bundle.gerbers.files.filter((file) => file.parsed !== undefined && file.parsed.ok === true)
          const rendered = renderGerberSvg(layers, { width: 960, height: 720 })
          if (rendered.ok !== true) return rendered
          const previewDir = join(projectDir, '.engineering-hub', 'previews')
          mkdirSync(previewDir, { recursive: true })
          const previewPath = join(previewDir, basename(target).replace(/[^a-zA-Z0-9._-]+/g, '-') + '-layers.svg')
          atomicWrite(previewPath, rendered.svg + '\n')
          return {
            ok: true,
            preview: {
              path: previewPath,
              relativePath: previewPath.startsWith(projectDir) ? previewPath.slice(projectDir.length + 1) : previewPath,
              layers: rendered.layers,
              bounds: rendered.bounds,
              bytes: Buffer.byteLength(rendered.svg, 'utf8'),
            },
          }
        }
        if (action === 'preflight') {
          const result = preflightBundle(inspected.bundle)
          if (options.register === true) {
            const registered = registerReport(ctx, projectDir, target, 'preflight', result)
            if (registered !== undefined) result.artifact = registered.artifact
            if (registered !== undefined) result.run = registered.run
          }
          return result
        }
        if (options.register === true) {
          const registered = registerReport(ctx, projectDir, target, 'inspect', inspected)
          if (registered !== undefined) inspected.artifact = registered.artifact
          if (registered !== undefined) inspected.run = registered.run
        }
        return inspected
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

function registerReport(ctx, projectDir, target, kind, report) {
  const hub = ctx.get('designHub')
  if (hub === undefined || hub === null) return undefined
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const reports = join(projectDir, '.engineering-hub', 'reports')
  mkdirSync(reports, { recursive: true })
  const reportPath = join(reports, 'pcb-' + kind + '-' + stamp + '.json')
  atomicWrite(reportPath, JSON.stringify({ target, kind, report, createdAt: new Date().toISOString() }, null, 2) + '\n')
  const run = hub.runs.create({ engine: 'engineering', label: 'PCB ' + kind + ' · ' + basename(target), status: 'succeeded', input: { target, kind }, logs: '' }, projectDir)
  const created = hub.artifacts.add({
    title: 'PCB ' + kind + ' · ' + basename(target),
    paths: [reportPath],
    kind: 'doc',
    source: 'engineering',
    runId: run.ok === true ? run.run.id : '',
    tags: ['pcb', kind],
    notes: 'Generated by engineering-hub P0; JSON review report.',
  }, projectDir)
  return {
    artifact: created.ok === true ? created.artifact : undefined,
    run: run.ok === true ? run.run : undefined,
    error: created.ok === true ? undefined : created.error,
  }
}

export function apply(ctx) {
  registerEngineeringSkill(ctx, (message, error) => log(message, error instanceof Error ? error.message : String(error)))
  try {
    ctx.effect(() => ctx.tools.register(toolDefinition(ctx)), 'engineering-hub: tool engineering_inspect')
  } catch (error) {
    log('engineering_inspect registration failed', error instanceof Error ? error.message : String(error))
  }
}

export { toolDefinition, registerReport }
