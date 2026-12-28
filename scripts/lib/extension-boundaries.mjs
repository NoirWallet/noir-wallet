import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import tseslint from 'typescript-eslint'

export const sourceRoot = fileURLToPath(new URL('../../packages/extension/src/', import.meta.url))
const runtimes = ['popup', 'background']
const restrictedLayers = new Map([
  ['core', ['services', 'infrastructure', 'store', ...runtimes]],
  ['infrastructure', ['services', 'store', ...runtimes]],
  ['popup', ['background']],
  ['background', ['popup']],
  ['services', runtimes],
  ['store', ['services', ...runtimes]],
  ['lib', ['services', 'store', ...runtimes]],
  ['types', runtimes],
  ['ports', runtimes]
])
const nonReactLayers = new Set(['core', 'services', 'infrastructure'])
const genericChainFlows = new Set([
  'background/bootstrap/startup',
  'background/bootstrap/lifecycle-listeners',
  'background/bootstrap/network-mode',
  'background/messaging/router',
  'core/chains/chain-adapter',
  'popup/components/transaction/NetworkSendForm',
  'popup/hooks/useSwapFormNetworkFee',
  'popup/pages/send/send-asset-form',
  'services/portfolio/unified-portfolio-coordinator'
])

function isFamilySelector(node, sourceCode) {
  if (!node) return false
  if (node.type === 'ChainExpression' || node.type === 'TSAsExpression') {
    return isFamilySelector(node.expression, sourceCode)
  }
  const name =
    node.type === 'MemberExpression'
      ? node.computed
        ? staticString(node.property, sourceCode)
        : node.property.name
      : node.type === 'Identifier'
        ? node.name
        : undefined
  return /^(?:family|\w+Family)$/.test(name ?? '')
}
const restrictedServiceDomains = new Map([
  ['swap', ['shield', 'workflows']],
  ['shield', ['swap', 'workflows']]
])

function staticString(node, sourceCode, seen = new Set()) {
  if (!node || seen.has(node)) return
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (
    ['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'TSSatisfiesExpression'].includes(
      node.type
    )
  ) {
    return staticString(node.expression, sourceCode, seen)
  }
  if (node.type === 'Identifier') {
    for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
      const variable = scope.set.get(node.name)
      if (!variable) continue
      const declaration = variable.defs[0]?.node
      if (declaration?.parent?.kind !== 'const' || declaration.id?.type !== 'Identifier') return
      return staticString(declaration.init, sourceCode, new Set(seen).add(node))
    }
  }
  if (node.type === 'TemplateLiteral') {
    let value = node.quasis[0].value.cooked
    for (const [index, expression] of node.expressions.entries()) {
      const part = staticString(expression, sourceCode, seen)
      if (part === undefined) return
      value += part + node.quasis[index + 1].value.cooked
    }
    return value
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left, sourceCode, seen)
    const right = staticString(node.right, sourceCode, seen)
    if (left !== undefined && right !== undefined) return left + right
  }
}

function sourcePath(filename) {
  return relative(sourceRoot, filename).split(sep).join('/')
}

function referencePath(specifier, filename) {
  const [path] = specifier.split(/[?#]/, 1)
  if (/^(react|react-dom)(\/|$)/.test(path)) return 'react'
  if (path.startsWith('@/')) return sourcePath(resolve(sourceRoot, path.slice(2)))
  if (/^\/?src\//.test(path)) return sourcePath(resolve(sourceRoot, path.replace(/^\/?src\//, '')))
  if (isAbsolute(path) || /^\.{1,2}(\/|$)/.test(path))
    return sourcePath(resolve(dirname(filename), path))
}

function forbidden(layer, target) {
  if (target === 'react') return nonReactLayers.has(layer)
  if (
    layer === 'popup' &&
    /^(?:services\/chains\/(?:transaction-signing|[\w-]+\/[\w-]+-transfer-orchestrator)|infrastructure\/(?:chains|zcash)\/(?:.*\/)?(?:base64-transaction-adapter|[\w-]*transaction-network-adapter))(?:\.[cm]?[jt]s)?$/.test(
      target
    )
  )
    return true
  if (layer === 'core' && /^lib\/fetch(?:\/index)?(?:\.[cm]?[jt]sx?)?$/.test(target)) return true
  return restrictedLayers.get(layer)?.includes(target.split('/')[0])
}

function boundaryVisitors(context, collect) {
  const filename = context.physicalFilename
  const file = sourcePath(filename)
  const generic = genericChainFlows.has(file.replace(/\.[cm]?[jt]sx?$/, ''))
  const [layer, ...directories] = sourcePath(dirname(filename)).split('/')
  const references = collect && new Set()
  collect?.set(file, references)

  function check(node, glob = false) {
    const specifier = staticString(node, context.sourceCode)
    if (specifier === undefined || (glob && /[*?{}[\]!]/.test(specifier))) {
      context.report({
        node,
        message: 'Use a statically resolvable module path so architecture checks can verify it.'
      })
      return
    }
    const target = referencePath(specifier, filename)
    if (!target) return
    references?.add(target)
    const [targetLayer, domain] = target.split('/')
    if (forbidden(layer, target)) {
      context.report({ node, message: `The ${layer} layer must not reference ${target}.` })
    }
    if (layer === 'popup') {
      if (
        /^services\/chains\/(?:[\w-]+\/[\w-]+-wallet-client|wallet-runtime-client)(?:\.[cm]?[jt]s)?$/.test(
          target
        )
      ) {
        const declaration = node.parent
        const allowed =
          declaration.type === 'TSImportType' ||
          declaration.importKind === 'type' ||
          declaration.exportKind === 'type' ||
          (declaration.type === 'ImportDeclaration' &&
            declaration.specifiers.length > 0 &&
            declaration.specifiers.every(
              specifier =>
                specifier.importKind === 'type' ||
                (specifier.type === 'ImportSpecifier' &&
                  specifier.imported.name?.endsWith('WalletClientError'))
            ))
        if (!allowed)
          context.report({
            node,
            message: 'Use @/services/chains/transfer-adapters for wallet transfers in Popup.'
          })
      }
      if (
        /^(lib\/fetch(?:\/index)?|services\/api\/noir-api-client)(?:\.[cm]?[jt]sx?)?$/.test(target)
      ) {
        context.report({
          node,
          message: 'Call a business service instead of a transport client from Popup.'
        })
      }
      const entry = target.match(/^(services\/(?:balance|market)|store\/(?:balance|price))\//)?.[1]
      if (entry) context.report({ node, message: `Use the public @/${entry} entry point.` })
    }
    if (layer !== 'services' || targetLayer !== 'services') return
    const from = directories[0]
    if (
      from === 'clients'
        ? domain !== 'clients'
        : restrictedServiceDomains.get(from)?.includes(domain)
    ) {
      context.report({
        node,
        message: `services/${from} must not reference services/${domain} directly.`
      })
    }
  }

  return {
    'BinaryExpression, SwitchCase'(node) {
      if (!generic) return
      const pairs =
        node.type === 'SwitchCase'
          ? [[node.parent.discriminant, node.test]]
          : ['===', '!==', '==', '!='].includes(node.operator)
            ? [
                [node.left, node.right],
                [node.right, node.left]
              ]
            : []
      if (
        pairs.some(
          ([selector, value]) =>
            isFamilySelector(selector, context.sourceCode) &&
            staticString(value, context.sourceCode) !== undefined
        )
      ) {
        context.report({
          node,
          message:
            'Dispatch through a registered capability instead of branching on a chain family in a shared workflow.'
        })
      }
    },
    Program(node) {
      if (['core', ...runtimes].includes(layer) && directories.includes('services')) {
        context.report({
          node,
          message: `Use the top-level services layer instead of a services directory inside ${layer}.`
        })
      }
    },
    'ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression, TSImportType'(
      node
    ) {
      if (node.source) check(node.source)
    },
    TSExternalModuleReference: node => check(node.expression),
    "CallExpression[callee.name='require'], CallExpression[callee.object.name='require'][callee.property.name='resolve']"(
      node
    ) {
      if (node.arguments.length) check(node.arguments[0])
    },
    "CallExpression[callee.object.type='MetaProperty'][callee.property.name='glob']"(node) {
      check(node.arguments[0] ?? node, true)
    },
    'JSXElement, JSXFragment'(node) {
      if (nonReactLayers.has(layer)) context.report({ node, message: `Keep JSX out of ${layer}.` })
    }
  }
}

export function extensionBoundaries(collect) {
  const rule = { meta: { schema: [] }, create: context => boundaryVisitors(context, collect) }
  return {
    files: ['packages/extension/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    ignores: [
      'packages/extension/src/lib/wasm-pkg/**',
      'packages/extension/src/infrastructure/generated/**/*.d.ts'
    ],
    languageOptions: { parser: tseslint.parser },
    plugins: { architecture: { rules: { 'direct-layer-references': rule } } },
    rules: { 'architecture/direct-layer-references': 'error' }
  }
}

export function indirectViolations(graph) {
  const violations = []
  for (const layer of restrictedLayers.keys()) {
    const roots = [...graph.keys()].filter(file => file.startsWith(`${layer}/`))
    const seen = new Set(roots)
    const queue = roots.map(file => [file])
    for (const chain of queue) {
      for (const target of graph.get(chain.at(-1)) ?? []) {
        if (seen.has(target)) continue
        seen.add(target)
        if (forbidden(layer, target)) {
          if (chain.length > 1) violations.push([...chain, target])
        } else if (graph.has(target)) queue.push([...chain, target])
      }
    }
  }
  return violations
}
