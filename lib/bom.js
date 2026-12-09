/**
 * BOM CSV review. Accepts common header aliases; does not validate electrical
 * values or supplier availability.
 */
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  const source = String(text).replace(/^\uFEFF/, '')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') {
      field += char
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((entry) => entry.some((cell) => cell.trim() !== ''))
}

function headerIndex(headers, names) {
  for (let index = 0; index < headers.length; index += 1) {
    if (names.includes(headers[index].toLowerCase().trim())) return index
  }
  return -1
}

export function inspectBom(text, path = '') {
  const rows = parseCsv(text)
  if (rows.length === 0) return { ok: false, error: 'BOM 为空。' }
  const headers = rows[0].map((cell) => cell.trim())
  const refIndex = headerIndex(headers, ['reference', 'references', 'designator', 'designators', 'ref', 'refs'])
  const qtyIndex = headerIndex(headers, ['quantity', 'qty', 'count'])
  const valueIndex = headerIndex(headers, ['value', 'comment', 'description'])
  const footprintIndex = headerIndex(headers, ['footprint', 'package'])
  if (refIndex < 0) return { ok: false, error: 'BOM 缺少 Reference/Designator 列。' }
  const references = []
  const duplicates = []
  const missingQuantity = []
  const missingReference = []
  const items = []
  for (const [rowIndex, row] of rows.slice(1).entries()) {
    const reference = String(row[refIndex] || '').trim()
    const quantity = qtyIndex < 0 ? 1 : Number(row[qtyIndex])
    if (reference === '') {
      missingReference.push(rowIndex + 2)
      continue
    }
    const refs = reference.split(/[,\s;]+/).map((entry) => entry.trim()).filter(Boolean)
    for (const ref of refs) {
      if (references.includes(ref)) duplicates.push(ref)
      references.push(ref)
    }
    if (qtyIndex >= 0 && (!Number.isFinite(quantity) || quantity <= 0)) missingQuantity.push(reference)
    items.push({
      reference,
      quantity: Number.isFinite(quantity) ? quantity : 0,
      value: valueIndex < 0 ? '' : String(row[valueIndex] || '').trim(),
      footprint: footprintIndex < 0 ? '' : String(row[footprintIndex] || '').trim(),
    })
  }
  return {
    ok: true,
    bom: { path, headers, rows: items.length, references, duplicates, missingQuantity, missingReference, items: items.slice(0, 500) },
    warnings: duplicates.length > 0 ? ['BOM 有重复位号：' + duplicates.slice(0, 12).join(', ')] : [],
  }
}
