/**
 * Minimal S-expression parser for KiCad files.
 * Returns nested arrays; atoms are strings (numbers stay strings to preserve
 * KiCad formatting). Quoted strings are unescaped.
 */
export function parseSexpr(text) {
  const tokens = String(text).match(/\(|\)|"(?:\\.|[^"\\])*"|[^\s()]+/g) || []
  let index = 0
  function parse() {
    const token = tokens[index]
    if (token === undefined) throw new Error('unexpected end of S-expression')
    index += 1
    if (token === '(') {
      const list = []
      while (tokens[index] !== ')' && index < tokens.length) list.push(parse())
      if (tokens[index] !== ')') throw new Error('missing closing parenthesis')
      index += 1
      return list
    }
    if (token === ')') throw new Error('unexpected closing parenthesis')
    if (token.startsWith('"')) {
      return token.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    return token
  }
  const root = parse()
  if (index !== tokens.length) throw new Error('trailing tokens after root S-expression')
  return root
}

export function atom(node) {
  return typeof node === 'string' ? node : Array.isArray(node) ? atom(node[0]) : ''
}

export function children(node, name) {
  if (!Array.isArray(node)) return []
  return node.slice(1).filter((child) => Array.isArray(child) && atom(child) === name)
}

export function child(node, name) {
  return children(node, name)[0]
}

export function childAtoms(node, name) {
  const found = child(node, name)
  return Array.isArray(found) ? found.slice(1) : []
}

export function walk(node, visitor) {
  if (!Array.isArray(node)) return
  visitor(node)
  for (const childNode of node) walk(childNode, visitor)
}
