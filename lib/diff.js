/**
 * KiCad board-to-board diff. Compares parsed board stats; it does not compare
 * copper shapes or netlist connectivity beyond names.
 */
function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000
}

function point(value) {
  return Array.isArray(value) ? [round(value[0]), round(value[1])] : undefined
}

function samePoint(left, right) {
  if (left === undefined || right === undefined) return left === right
  return Math.abs(left[0] - right[0]) < 0.001 && Math.abs(left[1] - right[1]) < 0.001
}

function pairMap(items, keyOf) {
  const map = new Map()
  for (const item of items || []) map.set(keyOf(item), item)
  return map
}

function compareFields(left, right, fields) {
  const changed = []
  for (const field of fields) {
    if (field === 'at') {
      if (samePoint(left.at, right.at) === false) changed.push('at')
    } else if (field === 'maskLayers') {
      if (JSON.stringify(left.maskLayers || []) !== JSON.stringify(right.maskLayers || [])) changed.push('maskLayers')
    } else if (left[field] !== right[field]) changed.push(field)
  }
  return changed
}

function itemMap(items, keyOf) {
  return pairMap(items, keyOf)
}

function diffItems(oldItems, newItems, keyOf, describe, fields) {
  const oldMap = itemMap(oldItems, keyOf)
  const newMap = itemMap(newItems, keyOf)
  const added = []
  const removed = []
  const modified = []
  for (const [key, item] of newMap) {
    if (!oldMap.has(key)) added.push(describe(item))
    else {
      const before = oldMap.get(key)
      const changed = compareFields(
        { ...before, at: [before.x, before.y] },
        { ...item, at: [item.x, item.y] },
        fields,
      )
      if (changed.length > 0) modified.push({ key, changed, before: describe(before), after: describe(item) })
    }
  }
  for (const [key, item] of oldMap) if (!newMap.has(key)) removed.push(describe(item))
  return { added, removed, modified }
}

function signature(item) {
  return JSON.stringify(item)
}

function diffMultiset(oldItems, newItems) {
  const count = (items) => {
    const map = new Map()
    for (const item of items || []) map.set(signature(item), (map.get(signature(item)) || 0) + 1)
    return map
  }
  const before = count(oldItems)
  const after = count(newItems)
  let added = 0
  let removed = 0
  for (const [key, value] of after) added += Math.max(0, value - (before.get(key) || 0))
  for (const [key, value] of before) removed += Math.max(0, value - (after.get(key) || 0))
  return { added, removed }
}

export function diffKicad(oldBoard, newBoard) {
  if (oldBoard === undefined || newBoard === undefined) return { ok: false, error: 'diff 需要两版 PCB。' }
  const footprints = diffItems(
    oldBoard.footprintDetails,
    newBoard.footprintDetails,
    (item) => item.reference,
    (item) => ({ reference: item.reference, footprint: item.footprint, x: round(item.x), y: round(item.y), pads: item.pads }),
    ['footprint', 'layer', 'pads', 'at'],
  )
  const pads = diffItems(
    oldBoard.padDetails,
    newBoard.padDetails,
    (item) => item.reference + ':' + item.number,
    (item) => ({ reference: item.reference, number: item.number, type: item.type, shape: item.shape, x: round(item.x), y: round(item.y), width: round(item.width), height: round(item.height), maskLayers: item.maskLayers }),
    ['type', 'shape', 'width', 'height', 'maskLayers', 'at'],
  )
  const oldNets = new Set(Object.values(oldBoard.netMap || {}))
  const newNets = new Set(Object.values(newBoard.netMap || {}))
  const nets = {
    added: Array.from(newNets).filter((name) => oldNets.has(name) === false),
    removed: Array.from(oldNets).filter((name) => newNets.has(name) === false),
  }
  const tracks = diffMultiset(oldBoard.trackDetails || [], newBoard.trackDetails || [])
  const vias = diffMultiset(oldBoard.viaDetails || [], newBoard.viaDetails || [])
  const oldLayers = (oldBoard.layers || []).map((layer) => layer.name)
  const newLayers = (newBoard.layers || []).map((layer) => layer.name)
  const layers = {
    added: newLayers.filter((name) => oldLayers.includes(name) === false),
    removed: oldLayers.filter((name) => newLayers.includes(name) === false),
  }
  const meta = {
    sizeBefore: oldBoard.size,
    sizeAfter: newBoard.size,
    thicknessBefore: oldBoard.thickness,
    thicknessAfter: newBoard.thickness,
    sizeChanged: oldBoard.size === undefined || newBoard.size === undefined
      ? oldBoard.size !== newBoard.size
      : Math.abs(oldBoard.size.width - newBoard.size.width) > 0.001 || Math.abs(oldBoard.size.height - newBoard.size.height) > 0.001,
    thicknessChanged: Math.abs((oldBoard.thickness || 0) - (newBoard.thickness || 0)) > 0.001,
  }
  const summary = {
    footprints: { added: footprints.added.length, removed: footprints.removed.length, modified: footprints.modified.length },
    pads: { added: pads.added.length, removed: pads.removed.length, modified: pads.modified.length },
    nets: { added: nets.added.length, removed: nets.removed.length },
    tracks,
    vias,
    layers: { added: layers.added.length, removed: layers.removed.length },
    meta: { sizeChanged: meta.sizeChanged, thicknessChanged: meta.thicknessChanged },
  }
  const changed = summary.footprints.added + summary.footprints.removed + summary.footprints.modified +
    summary.pads.added + summary.pads.removed + summary.pads.modified +
    summary.nets.added + summary.nets.removed + tracks.added + tracks.removed + vias.added + vias.removed +
    summary.layers.added + summary.layers.removed + (meta.sizeChanged ? 1 : 0) + (meta.thicknessChanged ? 1 : 0)
  return { ok: true, changed, diff: { summary, footprints, pads, nets, tracks, vias, layers, meta } }
}

export function renderKicadDiff(value) {
  if (value === null || value === undefined || value.ok !== true) return '# KiCad diff\n\n' + String(value?.error || 'No result.')
  const diff = value.diff
  const s = diff.summary
  const lines = [
    '# KiCad diff',
    '',
    '- changed: ' + String(value.changed) + (value.changed === 0 ? '（两版一致）' : ''),
    '',
    '## Summary',
    '- footprints: +' + String(s.footprints.added) + ' / -' + String(s.footprints.removed) + ' / ~' + String(s.footprints.modified),
    '- pads: +' + String(s.pads.added) + ' / -' + String(s.pads.removed) + ' / ~' + String(s.pads.modified),
    '- nets: +' + String(s.nets.added) + ' / -' + String(s.nets.removed),
    '- tracks: +' + String(s.tracks.added) + ' / -' + String(s.tracks.removed),
    '- vias: +' + String(s.vias.added) + ' / -' + String(s.vias.removed),
    '- layers: +' + String(s.layers.added) + ' / -' + String(s.layers.removed),
    '- meta: size ' + String(s.meta.sizeChanged ? 'changed' : 'same') + ' · thickness ' + String(s.meta.thicknessChanged ? 'changed' : 'same'),
  ]
  if (diff.footprints.added.length > 0) {
    lines.push('', '## Added footprints', ...diff.footprints.added.map((item) => '- ' + item.reference + ' · ' + item.footprint + ' @ ' + String(item.x) + ',' + String(item.y)))
  }
  if (diff.footprints.removed.length > 0) {
    lines.push('', '## Removed footprints', ...diff.footprints.removed.map((item) => '- ' + item.reference + ' · ' + item.footprint))
  }
  if (diff.footprints.modified.length > 0) {
    lines.push('', '## Modified footprints', ...diff.footprints.modified.map((item) => '- ' + item.key + ' · ' + item.changed.join(', ') + ' · ' + item.before.footprint + ' → ' + item.after.footprint))
  }
  if (diff.nets.added.length > 0 || diff.nets.removed.length > 0) {
    lines.push('', '## Nets')
    if (diff.nets.added.length > 0) lines.push('- added: ' + diff.nets.added.join(', '))
    if (diff.nets.removed.length > 0) lines.push('- removed: ' + diff.nets.removed.join(', '))
  }
  if (diff.pads.modified.length > 0) {
    lines.push('', '## Modified pads', ...diff.pads.modified.slice(0, 40).map((item) => '- ' + item.key + ' · ' + item.changed.join(', ')))
  }
  return lines.join('\n')
}
