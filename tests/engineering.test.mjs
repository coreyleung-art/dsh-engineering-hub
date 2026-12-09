/**
 * Engineering Hub P0 tests: KiCad PCB, BOM, Gerber inventory and preflight.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectBundle, preflightBundle, renderEngineeringInspect, renderEngineeringPreflight, compareBomFootprints, compareMaskOpenings } from '../lib/review.js'
import { inspectKicad } from '../lib/kicad.js'
import { inspectBom } from '../lib/bom.js'
import { inspectGerberFiles } from '../lib/gerber.js'
import { parseGerber, renderGerberSvg } from '../lib/gerber-parse.js'
import { diffKicad, renderKicadDiff } from '../lib/diff.js'
import { parseDrcReport } from '../lib/drc.js'

let checks = 0
function check(name, value) {
  checks += 1
  if (!value) throw new Error('failed: ' + name)
}

const pcb = `(kicad_pcb (version 20240108) (generator pcbnew)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))
  (net 0 "") (net 1 "GND") (net 2 "VCC")
  (footprint "Package_SO:SOIC-8" (layer "F.Cu") (at 100 100)
    (property "Reference" "U1" (at 0 0) (layer "F.SilkS"))
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 1 "GND")))
  (footprint "Resistor_SMD:R_0402" (layer "F.Cu") (at 110 100)
    (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste") (net 2 "VCC")))
  (segment (start 100 100) (end 110 100) (width 0.25) (layer "F.Cu") (net 1))
  (via (at 105 100) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))
  (gr_line (start 0 0) (end 50 0) (layer "Edge.Cuts"))
  (gr_line (start 50 0) (end 50 30) (layer "Edge.Cuts"))
  (gr_line (start 50 30) (end 0 30) (layer "Edge.Cuts"))
  (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts"))
)`

const bom = `Reference,Value,Footprint,Quantity
"U1",MCU,SOIC-8,1
"R1, R2",10k,0402,2
`

const dir = mkdtempSync(join(tmpdir(), 'engineering-hub-'))
try {
  writeFileSync(join(dir, 'board.kicad_pcb'), pcb)
  writeFileSync(join(dir, 'bom.csv'), bom)
  mkdirSync(join(dir, 'gerber'))
  for (const name of ['board-F_Cu.gtl', 'board-B_Cu.gbl', 'board-F_Mask.gts', 'board-B_Mask.gbs', 'board-F_SilkS.gto', 'board-Edge_Cuts.gko', 'board.drl']) {
    writeFileSync(join(dir, 'gerber', name), name === 'board-Edge_Cuts.gko'
      ? '%FSLAX44Y44*%\n%MOMM*%\n%ADD10C,0.100000*%\nD10*\nX0Y0D02*\nX500000Y0D01*\nX500000Y300000D01*\nX0Y300000D01*\nX0Y0D01*\nM02*\n'
      : name === 'board-F_Mask.gts'
        ? '%FSLAX44Y44*%\n%MOMM*%\n%ADD10R,1.100000X1.100000*%\nD10*\nX1000000Y1000000D03*\nX1100000Y1000000D03*\nM02*\n'
        : 'x')
  }

  const board = inspectKicad(pcb)
  check('board parse', board.ok === true)
  check('board layers', board.board.layers.length === 5)
  check('board footprints', board.board.footprints === 2 && board.board.references.join(',') === 'U1,R1')
  check('board footprint details', board.board.footprintDetails.length === 2 && board.board.footprintDetails[0].footprint.includes('SOIC-8'))
  check('board pads', board.board.pads === 2)
  check('board tracks', board.board.tracks === 1 && board.board.minTrackWidth === 0.25)
  check('board vias', board.board.vias === 1 && board.board.minViaDrill === 0.4)
  check('board size', board.board.size.width === 50 && board.board.size.height === 30)

  const parsedBom = inspectBom(bom)
  check('bom parse', parsedBom.ok === true && parsedBom.bom.references.length === 3)
  check('bom no duplicates', parsedBom.bom.duplicates.length === 0)
  const mismatchBom = inspectBom('Reference,Value,Footprint,Quantity\nU1,MCU,SOIC-8,1\nR1,10k,0603,1\n')
  const footprintCheck = compareBomFootprints(board.board, mismatchBom.bom)
  check('bom footprint match', footprintCheck.mismatches.length === 1 && footprintCheck.mismatches[0].reference === 'R1')

  const parsedGerber = parseGerber('%FSLAX44Y44*%\n%MOMM*%\n%ADD10C,0.200000*%\nD10*\nX0Y0D02*\nX100000Y0D01*\nX100000Y50000D01*\nX0Y50000D01*\nX0Y0D01*\nM02*\n')
  check('gerber parse', parsedGerber.ok === true && parsedGerber.counts.segments === 4)
  check('gerber bounds', Math.abs(parsedGerber.bounds.min[0] + 0.1) < 0.2 && Math.abs(parsedGerber.bounds.max[0] - 10.1) < 0.2 && Math.abs(parsedGerber.bounds.max[1] - 5.1) < 0.2)
  const svg = renderGerberSvg([{ layer: 'Edge.Cuts', parsed: parsedGerber }])
  check('gerber svg', svg.ok === true && svg.svg.includes('<svg') && svg.svg.includes('<line'))

  const gerbers = inspectGerberFiles([
    { name: 'board-F_Cu.gtl', bytes: 1 }, { name: 'board-B_Cu.gbl', bytes: 1 }, { name: 'board-F_Mask.gts', bytes: 1 },
    { name: 'board-B_Mask.gbs', bytes: 1 }, { name: 'board-F_SilkS.gto', bytes: 1 }, { name: 'board-Edge_Cuts.gko', bytes: 1 },
    { name: 'board.drl', bytes: 1 },
  ])
  check('gerber layers', gerbers.gerbers.missing.length === 0)

  const inspected = inspectBundle(dir)
  check('bundle inspect', inspected.ok === true && inspected.bundle.board !== undefined)
  check('bundle bom', inspected.bundle.bom.references.length === 3)
  check('bundle gerbers', inspected.bundle.gerbers.layers.length === 7)
  check('bundle render', renderEngineeringInspect(inspected).includes('PCB'))
  const maskCheck = compareMaskOpenings(inspected.bundle.board, inspected.bundle.gerbers)
  check('mask pads parsed', inspected.bundle.board.padDetails.length === 2 && inspected.bundle.board.padDetails[0].maskLayers.includes('F.Mask'))
  check('mask openings matched', maskCheck.checked === 2 && maskCheck.missing.length === 0)
  const oneMask = parseGerber('%FSLAX44Y44*%\n%MOMM*%\n%ADD10R,1.100000X1.100000*%\nD10*\nX1000000Y1000000D03*\nM02*\n')
  const missingMask = compareMaskOpenings(inspected.bundle.board, { files: [{ layer: 'F.Mask', parsed: oneMask }] })
  check('mask missing opening', missingMask.missing.length === 1 && missingMask.missing[0].reference === 'R1')

  const preflight = preflightBundle(inspected.bundle)
  check('preflight ok', preflight.ok === true && preflight.verdict !== 'fail')
  check('preflight finding shape', preflight.findings.every((finding) => typeof finding.ruleId === 'string' && typeof finding.fix === 'string'))
  check('preflight render', renderEngineeringPreflight(preflight).includes('Engineering preflight'))

  const duplicate = inspectBom('Reference,Quantity\nU1,1\nU1,2\n')
  check('bom duplicate', duplicate.bom.duplicates.includes('U1'))

  const noEdge = pcb.replace(/\(gr_line[^\n]*\n/g, '')
  const noEdgeBoard = inspectKicad(noEdge)
  const noEdgeResult = preflightBundle({ board: noEdgeBoard.board, bom: parsedBom.bom, gerbers: gerbers.gerbers })
  check('missing outline fail', noEdgeResult.verdict === 'fail')

  const changedPcb = pcb
    .replace('(at 110 100)', '(at 112 100)')
    .replace('Resistor_SMD:R_0402', 'Resistor_SMD:R_0603')
    .replace('(net 2 "VCC")', '(net 2 "VCC") (net 3 "VBUS")')
    .replace('(width 0.25)', '(width 0.3)')
    .replace('(drill 0.4)', '(drill 0.3)')
  const changedBoard = inspectKicad(changedPcb)
  const diff = diffKicad(board.board, changedBoard.board)
  check('diff changed', diff.ok === true && diff.changed > 0)
  check('diff footprint modified', diff.diff.footprints.modified.some((item) => item.key === 'R1'))
  check('diff net added', diff.diff.nets.added.includes('VBUS'))
  check('diff track changed', diff.diff.tracks.added === 1 && diff.diff.tracks.removed === 1)
  check('diff render', renderKicadDiff(diff).includes('KiCad diff') && renderKicadDiff(diff).includes('R1'))
  const drc = parseDrcReport({
    violations: [{ severity: 'error', type: 'shorting_items', description: 'short' }, { severity: 'warning', type: 'via_dangling', description: 'via' }],
    unconnected_items: [{ severity: 'error', type: 'unconnected_items', description: 'open' }],
  })
  check('drc parser', drc.counts.errors === 2 && drc.counts.warnings === 1 && drc.violations.length === 3)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('engineering-hub: ' + String(checks) + ' checks passed')
