/**
 * PCB bundle discovery and deterministic handoff preflight.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { inspectBom } from './bom.js'
import { classifyGerber, inspectGerberFiles } from './gerber.js'
import { inspectKicadFile } from './kicad.js'

function fileRecord(path) {
  const stat = statSync(path)
  return { path, name: basename(path), bytes: stat.size, ext: extname(path).toLowerCase() }
}

function collectFiles(root) {
  const files = []
  const visit = (dir, depth) => {
    if (depth > 2) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path, depth + 1)
      else if (entry.isFile()) files.push(fileRecord(path))
    }
  }
  visit(root, 0)
  return files
}

function isGerber(file) {
  return classifyGerber(file.name) !== 'Unknown' || ['.drl', '.xln'].includes(file.ext)
}

export function inspectBundle(path) {
  if (typeof path !== 'string' || path === '') return { ok: false, error: 'inspect 需要文件或目录路径。' }
  if (!existsSync(path)) return { ok: false, error: '路径不存在：' + path }
  const stat = statSync(path)
  const files = stat.isDirectory() ? collectFiles(path) : [fileRecord(path)]
  const boardFile = files.find((file) => file.ext === '.kicad_pcb')
  const bomFile = files.find((file) => file.ext === '.csv')
  const gerberFiles = files.filter((file) => isGerber(file) && file.ext !== '.csv')
  const board = boardFile === undefined ? undefined : inspectKicadFile(boardFile.path)
  const bom = bomFile === undefined ? undefined : (() => {
    try {
      return inspectBom(readFileSync(bomFile.path, 'utf8'), bomFile.path)
    } catch (error) {
      return { ok: false, error: 'BOM 读取失败：' + String(error && error.message ? error.message : error) }
    }
  })()
  const gerberInputs = gerberFiles.map((file) => {
    try {
      return { ...file, text: readFileSync(file.path, 'utf8') }
    } catch {
      return file
    }
  })
  const gerbers = gerberFiles.length === 0 ? undefined : inspectGerberFiles(gerberInputs)
  const warnings = []
  for (const result of [board, bom, gerbers]) {
    if (result !== undefined && Array.isArray(result.warnings)) warnings.push(...result.warnings)
  }
  if (stat.isDirectory() && boardFile === undefined) warnings.push('目录中没有 .kicad_pcb 文件。')
  if (stat.isDirectory() && bomFile === undefined) warnings.push('目录中没有 BOM CSV 文件。')
  if (stat.isDirectory() && gerberFiles.length === 0) warnings.push('目录中没有 Gerber/Drill 文件。')
  const bundle = {
    root: path,
    isDirectory: stat.isDirectory(),
    files: files.map((file) => ({ name: file.name, path: file.path, bytes: file.bytes })),
  }
  if (board !== undefined && board.ok === true) bundle.board = board.board
  if (board !== undefined && board.ok !== true) bundle.boardError = board.error
  if (bom !== undefined && bom.ok === true) bundle.bom = bom.bom
  if (bom !== undefined && bom.ok !== true) bundle.bomError = bom.error
  if (gerbers !== undefined && gerbers.ok === true) bundle.gerbers = gerbers.gerbers
  return {
    ok: true,
    bundle,
    warnings,
  }
}

export function preflightBundle(bundle) {
  const findings = []
  const board = bundle?.board
  const bom = bundle?.bom
  const gerbers = bundle?.gerbers
  if (bundle?.boardError !== undefined) findings.push({ ruleId: 'pcb.parse', severity: 'error', where: 'board', expected: 'valid kicad_pcb', actual: bundle.boardError, fix: '确认 .kicad_pcb 完整且版本受支持。' })
  if (board === undefined) {
    findings.push({ ruleId: 'pcb.board', severity: 'error', where: 'board', expected: '.kicad_pcb', actual: 'missing', fix: '提供 KiCad PCB 文件。' })
  } else {
    if (board.footprints === 0) findings.push({ ruleId: 'pcb.footprints', severity: 'warning', where: 'board.footprints', expected: '> 0', actual: '0', fix: '确认 PCB 中有器件，或这是空板测试。' })
    if (board.tracks === 0) findings.push({ ruleId: 'pcb.tracks', severity: 'warning', where: 'board.tracks', expected: '> 0', actual: '0', fix: '确认走线已导入；空板无法评审布线。' })
    if (board.nets === 0) findings.push({ ruleId: 'pcb.nets', severity: 'warning', where: 'board.nets', expected: '> 0', actual: '0', fix: '检查网络表是否丢失。' })
    if (board.size === undefined || board.size.width <= 0 || board.size.height <= 0) findings.push({ ruleId: 'pcb.outline', severity: 'error', where: 'board.size', expected: 'Edge.Cuts bounds', actual: 'missing', fix: '补 Edge.Cuts 板框。' })
    if (board.minTrackWidth > 0 && board.minTrackWidth < 0.1) findings.push({ ruleId: 'pcb.track-width', severity: 'warning', where: 'board.minTrackWidth', expected: '>= 0.1 mm for review', actual: String(board.minTrackWidth) + ' mm', fix: '确认最小线宽符合板厂工艺。' })
    if (board.minViaDrill > 0 && board.minViaDrill < 0.2) findings.push({ ruleId: 'pcb.via-drill', severity: 'warning', where: 'board.minViaDrill', expected: '>= 0.2 mm for review', actual: String(board.minViaDrill) + ' mm', fix: '确认过孔孔径/环宽符合板厂能力。' })
    if (Array.isArray(board.layers) && board.layers.filter((layer) => /\.Cu$/.test(layer.name)).length < 2) findings.push({ ruleId: 'pcb.layers', severity: 'info', where: 'board.layers', expected: '>= 2 copper layers', actual: String(board.layers.length), fix: '确认单面板是预期设计。' })
  }
  if (bom === undefined) {
    findings.push({ ruleId: 'bom.file', severity: 'warning', where: 'bom', expected: 'CSV', actual: 'missing', fix: '补 BOM，便于核对位号与数量。' })
  } else {
    if (bom.duplicates.length > 0) findings.push({ ruleId: 'bom.duplicates', severity: 'error', where: 'bom.duplicates', expected: 'unique references', actual: bom.duplicates.slice(0, 20).join(', '), fix: '合并重复位号。' })
    if (bom.missingQuantity.length > 0) findings.push({ ruleId: 'bom.quantity', severity: 'warning', where: 'bom.quantity', expected: '> 0', actual: bom.missingQuantity.slice(0, 20).join(', '), fix: '补数量。' })
    if (bom.missingReference.length > 0) findings.push({ ruleId: 'bom.reference', severity: 'warning', where: 'bom.reference', expected: 'non-empty', actual: String(bom.missingReference.length) + ' rows', fix: '补位号或删除空行。' })
    if (board !== undefined && board.references.length > 0) {
      const boardRefs = new Set(board.references)
      const bomRefs = new Set(bom.references)
      const missing = board.references.filter((reference) => bomRefs.has(reference) === false)
      const extra = bom.references.filter((reference) => boardRefs.has(reference) === false)
      if (missing.length > 0) findings.push({ ruleId: 'bom.missing', severity: 'warning', where: 'bom.references', expected: 'PCB references covered', actual: missing.slice(0, 20).join(', '), fix: 'BOM 补 PCB 位号，或确认这些是 DNP/测试点。' })
      if (extra.length > 0) findings.push({ ruleId: 'bom.extra', severity: 'info', where: 'bom.references', expected: 'PCB references only', actual: extra.slice(0, 20).join(', '), fix: '确认 BOM 多出的位号是否来自其他板/版本。' })
      const footprintCheck = compareBomFootprints(board, bom)
      if (footprintCheck.mismatches.length > 0) {
        findings.push({
          ruleId: 'bom.footprint',
          severity: 'warning',
          where: 'bom.footprint',
          expected: 'BOM footprint matches PCB footprint',
          actual: footprintCheck.mismatches.slice(0, 12).map((entry) => entry.reference + ':' + entry.bomFootprint + '≠' + entry.pcbFootprint).join(', '),
          fix: '核对 BOM 封装与 PCB footprint；确认是否同封装不同命名，或版本不一致。',
        })
      }
    }
  }
  if (gerbers === undefined) {
    findings.push({ ruleId: 'gerber.file', severity: 'warning', where: 'gerbers', expected: 'Gerber + Drill', actual: 'missing', fix: '补制造文件，便于交接板厂。' })
  } else {
    for (const layer of gerbers.missing) findings.push({ ruleId: 'gerber.layer', severity: 'warning', where: 'gerbers.layers', expected: 'required 2-layer set', actual: 'missing ' + layer, fix: '从 PCB 重新导出该层；确认板层数。' })
    if (gerbers.unknown.length > 0) findings.push({ ruleId: 'gerber.unknown', severity: 'info', where: 'gerbers.unknown', expected: 'recognized names', actual: gerbers.unknown.slice(0, 12).join(', '), fix: '按 F.Cu/B.Cu/Mask/Silk/Edge/Drill 命名。' })
    const edge = gerbers.files.find((file) => file.layer === 'Edge.Cuts' && file.parsed && file.parsed.ok === true)
    if (edge !== undefined && edge.parsed.bounds !== undefined && board !== undefined && board.size !== undefined) {
      const gw = edge.parsed.bounds.max[0] - edge.parsed.bounds.min[0]
      const gh = edge.parsed.bounds.max[1] - edge.parsed.bounds.min[1]
      if (Math.abs(gw - board.size.width) > 1 || Math.abs(gh - board.size.height) > 1) {
        findings.push({ ruleId: 'gerber.edge', severity: 'warning', where: 'gerbers.edge', expected: String(board.size.width) + '×' + String(board.size.height) + ' mm', actual: String(gw) + '×' + String(gh) + ' mm', fix: '确认 Gerber 与 PCB 版本一致；边缘文件可能含工艺边。' })
      }
    }
    for (const file of gerbers.files) {
      if (file.parsed !== undefined && file.parsed.ok !== true) findings.push({ ruleId: 'gerber.parse', severity: 'warning', where: 'gerbers.' + file.name, expected: 'parseable RS-274X', actual: file.parsed.error, fix: '检查 Gerber 是否完整/是否使用了未支持宏。' })
    }
    const maskCheck = compareMaskOpenings(board, gerbers)
    if (maskCheck.originSuspect) {
      findings.push({ ruleId: 'mask.origin', severity: 'warning', where: 'gerbers.mask', expected: 'mask flashes align with pad coordinates', actual: String(maskCheck.missing.length) + ' pads unmatched', fix: '检查 Gerber 原点/偏移；当前匹配为坐标近似，可能是导出原点不同。' })
    } else if (maskCheck.missing.length > 0) {
      findings.push({ ruleId: 'mask.opening', severity: 'warning', where: 'gerbers.mask', expected: 'mask opening per exposed pad', actual: maskCheck.missing.slice(0, 12).map((pad) => pad.reference + '.' + pad.number + '@' + pad.layer).join(', '), fix: '确认阻焊开窗是否被误删/未导出；核对 pad 坐标与 Gerber 原点。' })
    }
  }
  const errors = findings.filter((finding) => finding.severity === 'error').length
  const warnings = findings.filter((finding) => finding.severity === 'warning').length
  return {
    ok: true,
    verdict: errors > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass',
    score: Math.max(0, Math.min(100, 100 - errors * 20 - warnings * 8)),
    findings,
    counts: { errors, warnings, infos: findings.length - errors - warnings },
    manual: [
      '确认板框/层叠/板厚与板厂工艺一致',
      '确认 BOM 版本、DNP、替代料与位号方向',
      '确认 Gerber/Drill 版本与 PCB 版本一致',
      '本工具不做 DRC/ERC、阻抗、信号完整性或安规认证',
    ],
  }
}

function text(value, limit = 80) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim().slice(0, limit)
}

function normalizeFootprint(value) {
  return String(value || '').toLowerCase().split(':').pop().replace(/[^a-z0-9]+/g, '')
}

function footprintMatches(left, right) {
  const a = normalizeFootprint(left)
  const b = normalizeFootprint(right)
  if (a === '' || b === '') return true
  return a === b || a.includes(b) || b.includes(a)
}

function pointInPolygon(point, polygon) {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index]
    const b = polygon[previous]
    const intersects = ((a[1] > point[1]) !== (b[1] > point[1])) &&
      (point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / ((b[1] - a[1]) || 1e-9) + a[0])
    if (intersects) inside = !inside
  }
  return inside
}

export function compareMaskOpenings(board, gerbers) {
  if (board === undefined || gerbers === undefined) return { checked: 0, missing: [], originSuspect: false, openings: 0 }
  const layers = new Map()
  for (const file of Array.isArray(gerbers.files) ? gerbers.files : []) {
    if ((file.layer === 'F.Mask' || file.layer === 'B.Mask') && file.parsed !== undefined && file.parsed.ok === true) {
      layers.set(file.layer, file.parsed)
    }
  }
  const pads = Array.isArray(board.padDetails) ? board.padDetails : []
  const missing = []
  let checked = 0
  let openings = 0
  for (const pad of pads) {
    for (const layer of pad.maskLayers) {
      const parsed = layers.get(layer)
      if (parsed === undefined) continue
      checked += 1
      openings += parsed.flashes.length + parsed.regions.length
      const tolerance = Math.max(0.75, Math.max(pad.width, pad.height) * 0.8)
      let found = false
      for (const flash of parsed.flashes) {
        if (Math.hypot(flash.x - pad.x, flash.y - pad.y) <= tolerance) {
          found = true
          break
        }
      }
      if (!found) {
        for (const region of parsed.regions) {
          if (Array.isArray(region.points) && region.points.length >= 3 && pointInPolygon([pad.x, pad.y], region.points)) {
            found = true
            break
          }
        }
      }
      if (!found) missing.push({ reference: pad.reference, number: pad.number, layer, x: pad.x, y: pad.y, width: pad.width, height: pad.height })
    }
  }
  return { checked, missing, originSuspect: checked > 0 && missing.length === checked && openings > 0, openings }
}

export function compareBomFootprints(board, bom) {
  if (board === undefined || bom === undefined) return { mismatches: [], checked: 0 }
  const byReference = new Map()
  for (const footprint of Array.isArray(board.footprintDetails) ? board.footprintDetails : []) {
    byReference.set(footprint.reference, footprint)
  }
  const mismatches = []
  let checked = 0
  for (const item of Array.isArray(bom.items) ? bom.items : []) {
    const refs = String(item.reference || '').split(/[,\s;]+/).map((entry) => entry.trim()).filter(Boolean)
    for (const reference of refs) {
      const boardFootprint = byReference.get(reference)
      if (boardFootprint === undefined) continue
      checked += 1
      if (item.footprint !== '' && boardFootprint.footprint !== '' && footprintMatches(item.footprint, boardFootprint.footprint) === false) {
        mismatches.push({ reference, bomFootprint: item.footprint, pcbFootprint: boardFootprint.footprint })
      }
    }
  }
  return { mismatches, checked }
}

export function renderEngineeringInspect(value) {
  if (value === null || value === undefined || value.ok !== true) return '# Engineering inspect\n\n' + String(value?.error || 'No result.')
  const board = value.bundle.board
  const bom = value.bundle.bom
  const gerbers = value.bundle.gerbers
  const lines = ['# Engineering inspect · PCB', '', '- root: `' + value.bundle.root + '`', '- files: ' + String(value.bundle.files.length)]
  if (board !== undefined) {
    lines.push('', '## Board')
    lines.push('- layers: ' + String(board.layers.length) + ' · footprints: ' + String(board.footprints) + ' · pads: ' + String(board.pads))
    lines.push('- tracks: ' + String(board.tracks) + ' · vias: ' + String(board.vias) + ' · nets: ' + String(board.nets))
    lines.push('- size: ' + (board.size === undefined ? 'unknown' : String(board.size.width) + '×' + String(board.size.height) + ' mm') + ' · thickness: ' + String(board.thickness) + ' mm')
    lines.push('- min track: ' + String(board.minTrackWidth) + ' mm · min via drill: ' + String(board.minViaDrill) + ' mm')
    if (board.references.length > 0) lines.push('- refs: ' + board.references.slice(0, 20).join(', ') + (board.references.length > 20 ? '…' : ''))
  } else {
    lines.push('', '- board: missing' + (value.bundle.boardError ? ' · ' + value.bundle.boardError : ''))
  }
  if (bom !== undefined) {
    lines.push('', '## BOM', '- rows: ' + String(bom.rows) + ' · refs: ' + String(bom.references.length) + (bom.duplicates.length > 0 ? ' · duplicates: ' + bom.duplicates.join(', ') : ''))
    const footprintCheck = compareBomFootprints(board, bom)
    if (footprintCheck.mismatches.length > 0) lines.push('- footprint mismatches: ' + footprintCheck.mismatches.slice(0, 8).map((entry) => entry.reference + ' ' + entry.bomFootprint + '≠' + entry.pcbFootprint).join(', '))
  }
  if (gerbers !== undefined) {
    lines.push('', '## Gerber', '- layers: ' + gerbers.layers.join(', ') + (gerbers.missing.length > 0 ? ' · missing: ' + gerbers.missing.join(', ') : ''))
    for (const file of gerbers.files.slice(0, 12)) {
      if (file.parsed !== undefined && file.parsed.ok === true) lines.push('- ' + file.layer + ' `' + file.name + '` · ' + String(file.parsed.counts.segments) + ' seg · ' + String(file.parsed.counts.flashes) + ' flash · ' + String(file.parsed.counts.regions) + ' region')
    }
    const maskCheck = compareMaskOpenings(board, gerbers)
    if (maskCheck.checked > 0) lines.push('- mask openings: ' + String(maskCheck.checked) + ' checked · ' + String(maskCheck.missing.length) + ' unmatched' + (maskCheck.originSuspect ? ' · origin suspect' : ''))
  }
  if (Array.isArray(value.warnings) && value.warnings.length > 0) {
    lines.push('', '## Warnings', ...value.warnings.map((warning) => '- ' + text(warning, 240)))
  }
  return lines.join('\n')
}

export function renderEngineeringPreflight(value) {
  if (value === null || value === undefined || value.ok !== true) return '# Engineering preflight\n\n' + String(value?.error || 'No result.')
  const lines = ['# Engineering preflight · ' + String(value.verdict).toUpperCase(), '', '- score: ' + String(value.score) + '/100', '- errors: ' + String(value.counts.errors) + ' · warnings: ' + String(value.counts.warnings)]
  for (const finding of value.findings) lines.push('- [' + finding.severity + '] `' + finding.ruleId + '` ' + finding.where + ' · expected ' + finding.expected + ' · actual ' + finding.actual)
  if (value.manual.length > 0) {
    lines.push('', '## Manual')
    for (const item of value.manual) lines.push('- ' + item)
  }
  return lines.join('\n')
}
