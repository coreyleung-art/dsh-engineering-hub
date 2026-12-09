/**
 * KiCad PCB (.kicad_pcb) review parser. It reads the S-expression structure,
 * not a full connectivity/DRC engine.
 */
import { readFileSync } from 'node:fs'
import { atom, child, childAtoms, children, parseSexpr, walk } from './sexpr.js'

function number(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function referenceOf(footprint) {
  const properties = children(footprint, 'property')
  for (const property of properties) {
    if (atom(property[1]) === 'Reference' && typeof property[2] === 'string') return property[2]
  }
  const texts = children(footprint, 'fp_text')
  for (const text of texts) {
    if (atom(text[1]) === 'reference' && typeof text[2] === 'string') return text[2]
  }
  return ''
}

function collectCoords(node, output) {
  if (!Array.isArray(node)) return
  const head = atom(node)
  if (head === 'xy' || head === 'start' || head === 'end' || head === 'center' || head === 'mid') {
    const x = Number(node[1])
    const y = Number(node[2])
    if (Number.isFinite(x) && Number.isFinite(y)) output.push([x, y])
  }
  for (const childNode of node) collectCoords(childNode, output)
}

function hasEdgeLayer(node) {
  const layers = children(node, 'layer')
  for (const layer of layers) {
    if (layer.some((entry) => atom(entry) === 'Edge.Cuts')) return true
  }
  return false
}

export function inspectKicad(text, path = '') {
  let root
  try {
    root = parseSexpr(text)
  } catch (error) {
    return { ok: false, error: 'KiCad PCB 解析失败：' + String(error && error.message ? error.message : error) }
  }
  if (atom(root) !== 'kicad_pcb') return { ok: false, error: '不是 kicad_pcb 根节点。' }

  const layerNode = child(root, 'layers')
  const layers = []
  if (Array.isArray(layerNode)) {
    for (const entry of layerNode.slice(1)) {
      if (!Array.isArray(entry)) continue
      layers.push({ id: atom(entry[0]), name: typeof entry[1] === 'string' ? entry[1] : '', type: typeof entry[2] === 'string' ? entry[2] : '' })
    }
  }

  const footprints = children(root, 'footprint').concat(children(root, 'module'))
  const references = []
  const footprintDetails = []
  const padDetails = []
  let pads = 0
  for (const footprint of footprints) {
    const reference = referenceOf(footprint)
    const name = typeof footprint[1] === 'string' ? footprint[1] : ''
    const at = child(footprint, 'at')
    const footprintX = at === undefined ? 0 : number(atom(at[1]), 0)
    const footprintY = at === undefined ? 0 : number(atom(at[2]), 0)
    const padNodes = children(footprint, 'pad')
    if (reference !== '') references.push(reference)
    pads += padNodes.length
    footprintDetails.push({
      reference,
      footprint: name,
      layer: atom(childAtoms(footprint, 'layer')[0]),
      x: footprintX,
      y: footprintY,
      pads: padNodes.length,
    })
    for (const pad of padNodes) {
      const padAt = child(pad, 'at')
      const padSize = child(pad, 'size')
      const relativeX = padAt === undefined ? 0 : number(atom(padAt[1]), 0)
      const relativeY = padAt === undefined ? 0 : number(atom(padAt[2]), 0)
      const layerNames = childAtoms(pad, 'layers').map((entry) => atom(entry)).filter(Boolean)
      const maskLayers = []
      const hasAllMask = layerNames.includes('*.Mask')
      const hasFrontMask = layerNames.includes('F.Mask') || (hasAllMask && (layerNames.includes('F.Cu') || layerNames.includes('*.Cu')))
      const hasBackMask = layerNames.includes('B.Mask') || (hasAllMask && (layerNames.includes('B.Cu') || layerNames.includes('*.Cu')))
      if (hasFrontMask) maskLayers.push('F.Mask')
      if (hasBackMask) maskLayers.push('B.Mask')
      padDetails.push({
        reference,
        number: typeof pad[1] === 'string' ? pad[1] : '',
        type: atom(pad[2]),
        shape: atom(pad[3]),
        x: footprintX + relativeX,
        y: footprintY + relativeY,
        width: padSize === undefined ? 0 : number(atom(padSize[1]), 0),
        height: padSize === undefined ? 0 : number(atom(padSize[2]), 0),
        layers: layerNames,
        maskLayers,
      })
    }
  }

  const nets = children(root, 'net').map((node) => ({ id: atom(node[1]), name: typeof node[2] === 'string' ? node[2] : '' }))
  const segments = children(root, 'segment').concat(children(root, 'arc'))
  const tracks = []
  const trackDetails = []
  for (const segment of segments) {
    const width = number(atom(childAtoms(segment, 'width')[0]), 0)
    const layer = atom(childAtoms(segment, 'layer')[0])
    const net = atom(childAtoms(segment, 'net')[0])
    const start = child(segment, 'start')
    const end = child(segment, 'end')
    tracks.push({ width, layer, net })
    trackDetails.push({
      start: start === undefined ? undefined : [number(atom(start[1]), 0), number(atom(start[2]), 0)],
      end: end === undefined ? undefined : [number(atom(end[1]), 0), number(atom(end[2]), 0)],
      width,
      layer,
      net,
    })
  }

  const viaNodes = children(root, 'via')
  const vias = []
  const viaDetails = []
  for (const via of viaNodes) {
    const at = child(via, 'at')
    const detail = {
      x: at === undefined ? 0 : number(atom(at[1]), 0),
      y: at === undefined ? 0 : number(atom(at[2]), 0),
      size: number(atom(childAtoms(via, 'size')[0]), 0),
      drill: number(atom(childAtoms(via, 'drill')[0]), 0),
      layers: childAtoms(via, 'layers').map((entry) => atom(entry)).filter(Boolean),
    }
    vias.push({ size: detail.size, drill: detail.drill, layers: detail.layers })
    viaDetails.push(detail)
  }

  const edgeNodes = []
  walk(root, (node) => {
    const head = atom(node)
    if (['gr_line', 'gr_arc', 'gr_rect', 'gr_poly', 'fp_line', 'fp_arc', 'fp_rect'].includes(head) && hasEdgeLayer(node)) edgeNodes.push(node)
  })
  const coords = []
  for (const node of edgeNodes) collectCoords(node, coords)
  const bounds = coords.length === 0 ? undefined : coords.reduce((acc, point) => ({
    min: [Math.min(acc.min[0], point[0]), Math.min(acc.min[1], point[1])],
    max: [Math.max(acc.max[0], point[0]), Math.max(acc.max[1], point[1])],
  }), { min: [Infinity, Infinity], max: [-Infinity, -Infinity] })

  const general = child(root, 'general')
  const thickness = general === undefined ? 0 : number(atom(childAtoms(general, 'thickness')[0]), 0)
  const widths = tracks.map((track) => track.width).filter((width) => width > 0)
  const drills = vias.map((via) => via.drill).filter((drill) => drill > 0)
  const warnings = []
  if (edgeNodes.length === 0) warnings.push('未找到 Edge.Cuts 板框。')
  if (footprints.length === 0) warnings.push('没有 footprint。')
  if (tracks.length === 0) warnings.push('没有走线 segment。')
  return {
    ok: true,
    board: {
      path,
      version: atom(childAtoms(root, 'version')[0]) || '',
      generator: atom(childAtoms(root, 'generator')[0]) || '',
      layers,
      footprints: footprints.length,
      references,
      footprintDetails,
      padDetails,
      pads,
      tracks: tracks.length,
      trackDetails,
      vias: vias.length,
      viaDetails,
      nets: nets.filter((net) => net.name !== '').length,
      netMap: Object.fromEntries(nets.filter((net) => net.name !== '').map((net) => [net.id, net.name])),
      segments: edgeNodes.length,
      bounds,
      size: bounds === undefined ? undefined : { width: bounds.max[0] - bounds.min[0], height: bounds.max[1] - bounds.min[1] },
      thickness,
      minTrackWidth: widths.length === 0 ? 0 : Math.min(...widths),
      maxTrackWidth: widths.length === 0 ? 0 : Math.max(...widths),
      minViaDrill: drills.length === 0 ? 0 : Math.min(...drills),
      netNames: nets.filter((net) => net.name !== '').slice(0, 200).map((net) => net.name),
    },
    warnings,
  }
}

export function inspectKicadFile(path) {
  try {
    return inspectKicad(readFileSync(path, 'utf8'), path)
  } catch (error) {
    return { ok: false, error: 'KiCad PCB 读取失败：' + String(error && error.message ? error.message : error) }
  }
}
