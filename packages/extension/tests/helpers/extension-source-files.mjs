import { readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const extensionRoot = fileURLToPath(new URL('../..', import.meta.url))
export const sourceRoot = join(extensionRoot, 'src')
const generatedZcashPackage = join(sourceRoot, 'wasm/zcash')

export function collectSourceFiles(extensions, directory = sourceRoot) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (path === generatedZcashPackage) return []
    if (entry.isDirectory()) return collectSourceFiles(extensions, path)
    return extensions.includes(extname(entry.name)) ? [path] : []
  })
}
