/**
 * Minimal RS-274X Gerber parser for review/visualization.
 *
 * Supports the common subset: FS/MO/AD/LP, D01/D02/D03, G01/G02/G03,
 * G36/G37 regions, apertures C/R/O/P and line/flash/region geometry.
 * It does not implement aperture macros, step-repeat, or full polarity fill.
 */
const STEP = 24

function number(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parseAperture(shape, params) {
  const values = String(params || '').split('X').filter((entry) => entry !== '').map(Number)
  const width = Number.isFinite(values[0]) ? values[0] : 0
  const height = Number.isFinite(values[1]) ? values[1] : width
  return { shape, width, height, params: values.filter(Number.isFinite) }
}

function apertureSize(aperture) {
  if (aperture === undefined) return 0
  return Math.max(aperture.width || 0, aperture.height || 0)
}

function arcPoints(from, to, center, clockwise) {
  const start = Math.atan2(from[1] - center[1], from[0] - center[0])
  let end = Math.atan2(to[1] - center[1], to[0] - center[0])
  if (clockwise) {
    while (end >= start) end -= Math.PI * 2
  } else {
    while (end <= start) end += Math.PI * 2
  }
  const radius = Math.hypot(from[0] - center[0], from[1] - center[1])
  const points = []
  for (let index = 1; index <= STEP; index += 1) {
    const angle = start + (end - start) * (index / STEP)
    points.push([center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius])
  }
  return points
}

export function parseGerber(text) {
  const source = String(text)
  const state = {
    units: 'mm',
    decimals: 4,
    x: 0,
    y: 0,
    aperture: undefined,
    apertures: new Map(),
    interpolation: 1,
    region: false,
    regionPoints: [],
    polarity: 'dark',
    segments: [],
    flashes: [],
    regions: [],
    attributes: {},
    warnings: [],
  }
  const bounds = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
  const expand = (x, y, radius = 0) => {
    bounds.min[0] = Math.min(bounds.min[0], x - radius)
    bounds.min[1] = Math.min(bounds.min[1], y - radius)
    bounds.max[0] = Math.max(bounds.max[0], x + radius)
    bounds.max[1] = Math.max(bounds.max[1], y + radius)
  }
  const scale = () => state.units === 'inch' ? 25.4 : 1
  const coord = (value) => Number(value) / 10 ** state.decimals * scale()

  function parseExtended(block) {
    const body = block.slice(1, -1)
    for (const command of body.split('*')) {
      const entry = command.trim()
      if (entry === '') continue
      if (entry.startsWith('FSLA')) {
        const match = entry.match(/X(\d)(\d)Y(\d)(\d)/)
        if (match !== null) state.decimals = Number(match[2])
      } else if (entry === 'MOMM') state.units = 'mm'
      else if (entry === 'MOIN') state.units = 'inch'
      else if (entry.startsWith('ADD')) {
        const match = entry.match(/^ADD(\d+)([A-Za-z]+),?(.*)$/)
        if (match !== null) state.apertures.set(Number(match[1]), parseAperture(match[2].toUpperCase(), match[3]))
      } else if (entry === 'LPD') state.polarity = 'dark'
      else if (entry === 'LPC') state.polarity = 'clear'
      else if (entry.startsWith('TF.')) {
        const parts = entry.split(',')
        state.attributes[parts[0].slice(3)] = parts.slice(1).join(',')
      } else if (entry.startsWith('AM')) {
        state.warnings.push('忽略 aperture macro：' + entry.slice(0, 40))
      }
    }
  }

  function addSegment(to, width) {
    const from = [state.x, state.y]
    state.segments.push({ from, to, width, polarity: state.polarity })
    expand(from[0], from[1], width / 2)
    expand(to[0], to[1], width / 2)
  }

  function addFlash() {
    const size = apertureSize(state.aperture)
    if (state.aperture === undefined) state.warnings.push('D03 前没有选择 aperture')
    state.flashes.push({ x: state.x, y: state.y, aperture: state.aperture, polarity: state.polarity })
    expand(state.x, state.y, size / 2)
  }

  function processCommand(command) {
    const body = command.trim()
    if (body === '' || body.startsWith('G04')) return
    if (body === 'G01') { state.interpolation = 1; return }
    if (body === 'G02') { state.interpolation = 2; return }
    if (body === 'G03') { state.interpolation = 3; return }
    if (body === 'G36') { state.region = true; state.regionPoints = []; return }
    if (body === 'G37') {
      if (state.regionPoints.length >= 3) state.regions.push({ points: state.regionPoints.slice(), polarity: state.polarity })
      state.region = false
      state.regionPoints = []
      return
    }
    if (body === 'G74' || body === 'G75' || body === 'M02' || body === 'M00') return
    const apertureSelect = body.match(/^(?:G54)?D(\d+)$/)
    if (apertureSelect !== null) {
      const id = Number(apertureSelect[1])
      state.aperture = state.apertures.get(id)
      if (state.aperture === undefined && id >= 10) state.warnings.push('未定义 aperture D' + String(id))
      return
    }
    const xMatch = body.match(/X([+-]?\d+)/)
    const yMatch = body.match(/Y([+-]?\d+)/)
    const iMatch = body.match(/I([+-]?\d+)/)
    const jMatch = body.match(/J([+-]?\d+)/)
    const dMatch = body.match(/D(\d+)(?:\*?)$/)
    const operation = dMatch === null ? 1 : Number(dMatch[1])
    if (operation !== 1 && operation !== 2 && operation !== 3) return
    const nextX = xMatch === null ? state.x : coord(xMatch[1])
    const nextY = yMatch === null ? state.y : coord(yMatch[1])
    const width = apertureSize(state.aperture)
    if (operation === 3) {
      state.x = nextX
      state.y = nextY
      addFlash()
      return
    }
    if (state.region) {
      if (operation === 2) state.regionPoints.push([nextX, nextY])
      else if (state.interpolation === 1) state.regionPoints.push([nextX, nextY])
      else {
        const center = [state.x + (iMatch === null ? 0 : coord(iMatch[1])), state.y + (jMatch === null ? 0 : coord(jMatch[1]))]
        for (const point of arcPoints([state.x, state.y], [nextX, nextY], center, state.interpolation === 2)) state.regionPoints.push(point)
      }
      state.x = nextX
      state.y = nextY
      return
    }
    if (operation === 2) {
      state.x = nextX
      state.y = nextY
      return
    }
    if (state.interpolation === 1) addSegment([nextX, nextY], width)
    else {
      const center = [state.x + (iMatch === null ? 0 : coord(iMatch[1])), state.y + (jMatch === null ? 0 : coord(jMatch[1]))]
      const points = arcPoints([state.x, state.y], [nextX, nextY], center, state.interpolation === 2)
      let from = [state.x, state.y]
      for (const point of points) {
        state.segments.push({ from, to: point, width, polarity: state.polarity })
        expand(point[0], point[1], width / 2)
        from = point
      }
    }
    state.x = nextX
    state.y = nextY
  }

  try {
    const blocks = source.split(/(%[^%]*%)/g)
    for (const block of blocks) {
      if (block === '') continue
      if (block.startsWith('%')) parseExtended(block)
      else for (const command of block.split('*')) processCommand(command)
    }
    if (state.regionPoints.length >= 3) state.regions.push({ points: state.regionPoints.slice(), polarity: state.polarity })
    const empty = bounds.min[0] === Infinity
    return {
      ok: true,
      units: state.units,
      decimals: state.decimals,
      attributes: state.attributes,
      segments: state.segments,
      flashes: state.flashes,
      regions: state.regions,
      bounds: empty ? undefined : bounds,
      counts: { segments: state.segments.length, flashes: state.flashes.length, regions: state.regions.length },
      warnings: state.warnings.slice(0, 40),
    }
  } catch (error) {
    return { ok: false, error: 'Gerber 解析失败：' + String(error && error.message ? error.message : error) }
  }
}

export function renderGerberSvg(layers, options = {}) {
  const width = Math.max(320, Math.min(2400, Number(options.width) || 960))
  const height = Math.max(320, Math.min(2400, Number(options.height) || 720))
  const parsed = layers.filter((layer) => layer && layer.parsed && layer.parsed.ok === true)
  const all = []
  for (const layer of parsed) {
    const bounds = layer.parsed.bounds
    if (bounds !== undefined) all.push(bounds.min, bounds.max)
    for (const segment of layer.parsed.segments) all.push(segment.from, segment.to)
    for (const flash of layer.parsed.flashes) all.push([flash.x, flash.y])
    for (const region of layer.parsed.regions) all.push(...region.points)
  }
  if (all.length === 0) return { ok: false, error: '没有可渲染的 Gerber 几何。' }
  const minX = Math.min(...all.map((point) => point[0]))
  const maxX = Math.max(...all.map((point) => point[0]))
  const minY = Math.min(...all.map((point) => point[1]))
  const maxY = Math.max(...all.map((point) => point[1]))
  const pad = 24
  const scale = Math.min((width - pad * 2) / Math.max(0.0001, maxX - minX), (height - pad * 2) / Math.max(0.0001, maxY - minY))
  const project = (point) => [pad + (point[0] - minX) * scale, height - pad - (point[1] - minY) * scale]
  const colors = { 'F.Cu': '#d64545', 'B.Cu': '#3b6fd8', 'F.Mask': '#42a66b', 'B.Mask': '#8a5bbf', 'F.SilkS': '#d6a23b', 'B.SilkS': '#b8862b', 'Edge.Cuts': '#20252c', Drill: '#555b66' }
  const parts = ['<svg xmlns="http://www.w3.org/2000/svg" width="' + String(width) + '" height="' + String(height) + '" viewBox="0 0 ' + String(width) + ' ' + String(height) + '">', '<rect width="100%" height="100%" fill="#f7f8fa"/>']
  for (const layer of parsed) {
    const color = colors[layer.layer] || '#777777'
    for (const region of layer.parsed.regions) {
      const points = region.points.map(project).map((point) => String(Math.round(point[0] * 10) / 10) + ',' + String(Math.round(point[1] * 10) / 10)).join(' ')
      parts.push('<polygon points="' + points + '" fill="' + color + '" fill-opacity="0.16" stroke="' + color + '" stroke-width="0.8"/>')
    }
    for (const segment of layer.parsed.segments) {
      const a = project(segment.from)
      const b = project(segment.to)
      parts.push('<line x1="' + String(a[0]) + '" y1="' + String(a[1]) + '" x2="' + String(b[0]) + '" y2="' + String(b[1]) + '" stroke="' + color + '" stroke-width="' + String(Math.max(0.6, (segment.width || 0.1) * scale)) + '" stroke-linecap="round"/>')
    }
    for (const flash of layer.parsed.flashes) {
      const point = project([flash.x, flash.y])
      const radius = Math.max(1.5, apertureSize(flash.aperture) * scale / 2)
      parts.push('<circle cx="' + String(point[0]) + '" cy="' + String(point[1]) + '" r="' + String(radius) + '" fill="' + color + '" fill-opacity="0.7"/>')
    }
  }
  parts.push('<g font-family="system-ui,sans-serif" font-size="11" fill="#4a5568">')
  let legend = 0
  for (const layer of parsed) {
    parts.push('<text x="16" y="' + String(height - 12 - legend * 14) + '">' + layer.layer + '</text>')
    legend += 1
  }
  parts.push('</g></svg>')
  return { ok: true, svg: parts.join('\n'), bounds: { min: [minX, minY], max: [maxX, maxY] }, layers: parsed.map((layer) => layer.layer) }
}
