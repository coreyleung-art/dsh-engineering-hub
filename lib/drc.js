import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const CANDIDATES = [
  'kicad-cli',
  'C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe',
  'C:\\Users\\YOUR_USERNAME\\AppData\\Local\\Programs\\KiCad\\10.0\\bin\\kicad-cli.exe',
  'C:\\Program Files\\KiCad\\9.0\\bin\\kicad-cli.exe',
  'C:\\Program Files\\KiCad\\8.0\\bin\\kicad-cli.exe',
]

export function findKicadCli() {
  const env = process.env.KICAD_CLI
  const candidates = env ? [env].concat(CANDIDATES) : CANDIDATES
  for (const candidate of candidates) {
    try {
      if (candidate === 'kicad-cli') {
        const probe = spawnSync('where.exe', ['kicad-cli'], { encoding: 'utf8', windowsHide: true })
        const line = String(probe.stdout || '').split(/\r?\n/).find((entry) => entry.trim() !== '')
        if (probe.status === 0 && line) return line.trim()
      } else if (existsSync(candidate)) {
        return candidate
      }
    } catch { /* try the next candidate */ }
  }
  return undefined
}

export function parseDrcReport(value) {
  const raw = []
  if (Array.isArray(value?.violations)) raw.push(...value.violations)
  else if (Array.isArray(value?.drc?.violations)) raw.push(...value.drc.violations)
  if (Array.isArray(value?.unconnected_items)) raw.push(...value.unconnected_items)
  const violations = raw.map((entry, index) => {
    const items = Array.isArray(entry.items) ? entry.items : []
    return {
      index,
      severity: String(entry.severity || entry.level || 'warning').toLowerCase(),
      type: String(entry.type || entry.rule || entry.category || ''),
      description: String(entry.description || entry.message || entry.title || ''),
      items: items.slice(0, 8).map((item) => ({
        description: String(item.description || ''),
        x: Number.isFinite(item.pos?.x) ? item.pos.x : undefined,
        y: Number.isFinite(item.pos?.y) ? item.pos.y : undefined,
      })),
    }
  })
  const counts = { errors: 0, warnings: 0, infos: 0 }
  for (const violation of violations) {
    if (violation.severity.startsWith('error')) counts.errors += 1
    else if (violation.severity.startsWith('warn')) counts.warnings += 1
    else counts.infos += 1
  }
  return { violations, counts }
}

export function runKicadDrc(boardPath, outputDir) {
  const cli = findKicadCli()
  if (cli === undefined) return { ok: false, available: false, error: '未找到 kicad-cli；无法执行制造级 DRC。' }
  mkdirSync(outputDir, { recursive: true })
  const reportPath = join(outputDir, 'kicad-drc.json')
  const version = (() => {
    try { return String(execFileSync(cli, ['--version'], { encoding: 'utf8', windowsHide: true })).trim() } catch { return '' }
  })()
  const args = ['pcb', 'drc', '--format', 'json', '--severity-all', '--output', reportPath, boardPath]
  const result = spawnSync(cli, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0 && !existsSync(reportPath)) {
    return {
      ok: false,
      available: true,
      cli,
      version,
      error: 'kicad-cli DRC 失败：' + String(result.stderr || result.stdout || 'exit ' + String(result.status)),
    }
  }
  let report
  try { report = JSON.parse(readFileSync(reportPath, 'utf8')) } catch (error) {
    return { ok: false, available: true, cli, version, reportPath, error: 'DRC 报告不可解析：' + String(error && error.message ? error.message : error) }
  }
  const parsed = parseDrcReport(report)
  return { ok: true, available: true, cli, version, reportPath, ...parsed }
}

export function renderDrc(value) {
  if (value === null || value === undefined || value.ok !== true) return '# KiCad DRC\n\n' + String(value?.error || 'No result.')
  const lines = [
    '# KiCad DRC · ' + String(value.version || value.cli || 'kicad-cli'),
    '',
    '- errors: ' + String(value.counts.errors) + ' · warnings: ' + String(value.counts.warnings) + ' · infos: ' + String(value.counts.infos),
    '- report: `' + String(value.reportPath) + '`',
  ]
  for (const violation of value.violations.slice(0, 30)) {
    lines.push('- [' + violation.severity + '] ' + violation.type + ' · ' + violation.description)
  }
  return lines.join('\n')
}
