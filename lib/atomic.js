import { renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export function atomicWrite(path, content) {
  const temp = path + '.tmp-' + randomUUID().slice(0, 8)
  writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, path)
}
