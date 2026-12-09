/**
 * Gerber / drill inventory. Layer recognition comes from filename conventions;
 * this module does not parse apertures or copper geometry.
 */
const EXTENSION_LAYERS = {
  '.gtl': 'F.Cu',
  '.gbl': 'B.Cu',
  '.gts': 'F.Mask',
  '.gbs': 'B.Mask',
  '.gto': 'F.SilkS',
  '.gbo': 'B.SilkS',
  '.gko': 'Edge.Cuts',
  '.gm1': 'Edge.Cuts',
  '.g1': 'F.Cu',
  '.g2': 'B.Cu',
  '.drl': 'Drill',
  '.xln': 'Drill',
  '.nc': 'Drill',
}

const REQUIRED_LAYERS = ['F.Cu', 'B.Cu', 'F.Mask', 'B.Mask', 'F.SilkS', 'Edge.Cuts', 'Drill']

import { parseGerber } from './gerber-parse.js'

export function classifyGerber(name) {
  const lower = String(name).toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot < 0 ? '' : lower.slice(dot)
  if (EXTENSION_LAYERS[ext] !== undefined) return EXTENSION_LAYERS[ext]
  if (lower.includes('f_cu')) return 'F.Cu'
  if (lower.includes('b_cu')) return 'B.Cu'
  if (lower.includes('f_mask')) return 'F.Mask'
  if (lower.includes('b_mask')) return 'B.Mask'
  if (lower.includes('f_silkscreen') || lower.includes('f_silk')) return 'F.SilkS'
  if (lower.includes('b_silkscreen') || lower.includes('b_silk')) return 'B.SilkS'
  if (lower.includes('edge_cuts') || lower.includes('edge-cuts')) return 'Edge.Cuts'
  if (lower.includes('drill')) return 'Drill'
  return 'Unknown'
}

export function inspectGerberFiles(files) {
  const entries = files.map((file) => {
    const entry = {
      name: file.name,
      bytes: file.bytes,
      layer: classifyGerber(file.name),
    }
    if (typeof file.text === 'string') entry.parsed = parseGerber(file.text)
    return entry
  })
  const found = Array.from(new Set(entries.map((entry) => entry.layer).filter((layer) => layer !== 'Unknown')))
  const missing = REQUIRED_LAYERS.filter((layer) => found.includes(layer) === false)
  const unknown = entries.filter((entry) => entry.layer === 'Unknown').map((entry) => entry.name)
  const parseWarnings = []
  for (const entry of entries) {
    if (entry.parsed !== undefined && entry.parsed.ok !== true) parseWarnings.push(entry.name + '：' + entry.parsed.error)
  }
  return {
    ok: true,
    gerbers: { files: entries, layers: found, missing, unknown },
    warnings: [
      ...(missing.length > 0 ? ['缺少 Gerber/Drill 层：' + missing.join(', ')] : []),
      ...(unknown.length > 0 ? ['未识别文件：' + unknown.slice(0, 8).join(', ')] : []),
      ...parseWarnings,
    ],
  }
}
