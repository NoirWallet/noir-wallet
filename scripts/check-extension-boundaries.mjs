import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, resolve, sep } from 'node:path'
import { ESLint } from 'eslint'
import { extensionBoundaries, indirectViolations, sourceRoot } from './lib/extension-boundaries.mjs'

const require = createRequire(new URL('../packages/extension/package.json', import.meta.url))
const ts = require('typescript')
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true }
const cache = ts.createModuleResolutionCache(sourceRoot, path => path, options)
const references = new Map()
const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: extensionBoundaries(references),
  allowInlineConfig: false
})
const results = await eslint.lintFiles(['packages/extension/src'])
if (results.some(result => result.errorCount)) {
  console.error(await (await eslint.loadFormatter()).format(results))
  process.exitCode = 1
}

const graph = new Map()
let edges = 0
for (const [file, imports] of references) {
  const targets = new Set()
  for (const target of imports) {
    if (target === 'react') {
      targets.add(target)
      continue
    }
    const path = resolve(sourceRoot, target)
    const { resolvedModule } = ts.resolveModuleName(
      path,
      resolve(sourceRoot, file),
      options,
      ts.sys,
      cache
    )
    if (resolvedModule) {
      targets.add(relative(sourceRoot, resolvedModule.resolvedFileName).split(sep).join('/'))
    } else if (!existsSync(path)) {
      console.error(`Unresolved extension reference: ${file} -> ${target}`)
      process.exitCode = 1
    }
  }
  edges += targets.size
  graph.set(file, targets)
}
const violations = indirectViolations(graph)
for (const chain of violations) console.error(`Forbidden dependency: ${chain.join(' -> ')}`)
if (violations.length) process.exitCode = 1
console.log(`Checked ${graph.size} extension modules and ${edges} distinct dependencies.`)
