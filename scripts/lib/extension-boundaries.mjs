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
const operationsModule = 'core/chains/registry/operations'
const registrationLayers = new Map([
  ['address', 'core'],
  ['product', 'core'],
  ['read', 'infrastructure'],
  ['rpc', 'services'],
  ['transfer', 'services'],
  ['runtime', 'background'],
  ['signing', 'background']
])
const obsoleteAdapterEntry =
  /^(?:core\/chains\/chain-adapter|infrastructure\/chains\/chain-adapters)(?:\/|$)/
const transactionSigning =
  /^(?:services\/chains\/transaction-signing|infrastructure\/keyring\/(?:evm-transaction-signing|multichain\/signing-adapter(?:-near|-solana)?))$/
const transactionSubmission =
  /^(?:services\/chains\/[\w-]+\/[\w-]+-transfer-orchestrator|infrastructure\/(?:chains|zcash)\/(?:.*\/)?(?:base64-transaction-adapter|[\w-]*transaction-network-adapter))$/
const rawBroadcast = 'infrastructure/chains/transaction-broadcast'
const publicChainEntry = 'services/chains/index'
const trustedChainEntry = 'background/chains/index'
const signingAdapters = 'background/dapp/signing-adapters'
const deviceHandoffs = new Set([
  'services/hardware/keystone-transfer-adapters',
  'services/hardware/ledger-signing-client',
  'services/hardware/ledger-signing-view'
])
const transferAdapters = 'services/chains/transfer-adapters'
const familyTransferCapability = /^services\/chains\/(?:[\w-]+\/)+[\w-]+-transfer-capability$/
const coreAddresses = 'core/chains/registry/addresses'
const publicChainMessage = 'Use the public @/services/chains entry point.'
const genericChainFlows = new Set([
  'background/account/receive-targets',
  'background/activity/activity',
  'background/portfolio/portfolio',
  'background/bootstrap/chain-runtime',
  'background/bootstrap/startup',
  'background/bootstrap/lifecycle-listeners',
  'background/bootstrap/network-mode',
  'background/messaging/router',
  signingAdapters,
  trustedChainEntry,
  coreAddresses,
  operationsModule,
  'infrastructure/chains/readers',
  'popup/components/transaction/NetworkSendForm',
  'popup/hooks/useSwapFormNetworkFee',
  'popup/pages/send/send-asset-form',
  'popup/pages/send/send-page',
  'popup/pages/transactions/onchain-result/page',
  'services/account/receive-targets-client',
  'services/account/rpc-adapters',
  publicChainEntry,
  transferAdapters,
  'services/send/transfer-maximum',
  'services/send/send-family',
  'services/chains/account-transfer',
  'services/chains/chain-reads',
  'services/activity/onchain-result-adapters',
  'background/chains/native/native-transaction-monitor',
  'background/chains/native/native-transfer-controller',
  'services/portfolio/unified-portfolio-coordinator'
])

function isFamilySelector(node, sourceCode) {
  if (!node) return false
  if (
    [
      'ChainExpression',
      'TSAsExpression',
      'TSTypeAssertion',
      'TSNonNullExpression',
      'TSSatisfiesExpression'
    ].includes(node.type)
  ) {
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

function modulePath(path) {
  return path.replace(/\/$/, '').replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')
}

function isTypeOnlyReference(node) {
  return (
    node.type === 'TSImportType' ||
    node.importKind === 'type' ||
    node.exportKind === 'type' ||
    (node.specifiers?.length > 0 &&
      node.specifiers.every(
        specifier => specifier.importKind === 'type' || specifier.exportKind === 'type'
      ))
  )
}

function referencesRuntimeExport(declaration, name) {
  if (declaration.type !== 'ImportDeclaration' && declaration.type !== 'ExportNamedDeclaration') {
    return true
  }
  return (
    !declaration.specifiers.length ||
    declaration.specifiers.some(specifier => {
      if (specifier.importKind === 'type' || specifier.exportKind === 'type') return false
      const binding =
        specifier.type === 'ImportSpecifier'
          ? specifier.imported
          : specifier.type === 'ExportSpecifier'
            ? specifier.local
            : undefined
      return !binding || (binding.name ?? binding.value) === name
    })
  )
}

function isContractDeclaration(node) {
  if (['TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'EmptyStatement'].includes(node.type)) {
    return true
  }
  if (node.type === 'ImportDeclaration' || node.type === 'TSImportEqualsDeclaration') {
    return isTypeOnlyReference(node)
  }
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') {
    return node.declaration ? isContractDeclaration(node.declaration) : isTypeOnlyReference(node)
  }
  return node.type === 'ExportAllDeclaration' && node.exportKind === 'type'
}

function referencePath(specifier, filename) {
  const [path] = specifier.split(/[?#]/, 1)
  if (/^(react|react-dom)(\/|$)/.test(path)) return 'react'
  if (path.startsWith('@/')) return sourcePath(resolve(sourceRoot, path.slice(2)))
  if (/^\/?src\//.test(path)) return sourcePath(resolve(sourceRoot, path.replace(/^\/?src\//, '')))
  if (isAbsolute(path) || /^\.{1,2}(\/|$)/.test(path))
    return sourcePath(resolve(dirname(filename), path))
}

function isTransactionExecution(targetModule) {
  return transactionSigning.test(targetModule) || transactionSubmission.test(targetModule)
}

function forbidden(layer, target) {
  if (target === 'react') return nonReactLayers.has(layer)
  const entry = modulePath(target)
  const targetModule = entry.replace(/\/index$/, '')
  if (obsoleteAdapterEntry.test(entry)) return true
  if ((layer === 'popup' || layer === publicChainEntry) && isTransactionExecution(targetModule)) {
    return true
  }
  if (layer === 'core' && /^lib\/fetch(?:\/index)?(?:\.[cm]?[jt]sx?)?$/.test(target)) return true
  return restrictedLayers.get(layer)?.includes(target.split('/')[0])
}

function boundaryVisitors(context, collect) {
  const filename = context.physicalFilename
  const file = sourcePath(filename)
  const entry = modulePath(file)
  const generic = genericChainFlows.has(entry)
  const contract = /^core\/chains\/contracts\/[^/]+\.ts$/.test(file)
  const publicChains = entry === publicChainEntry
  const transfer = entry === transferAdapters
  const signing = entry === signingAdapters
  const readers = entry === 'infrastructure/chains/readers'
  const blocksSubmission = transfer || signing || readers
  const [layer, ...directories] = sourcePath(dirname(filename)).split('/')
  const publicConsumer = layer === 'popup' || (layer === 'services' && directories[0] !== 'chains')
  const references = collect && new Set()
  collect?.set(file, references)

  function checkRegistration(declaration) {
    if (isTypeOnlyReference(declaration)) return
    if (declaration.type === 'ImportDeclaration') {
      const bindings = context.sourceCode.getDeclaredVariables(declaration)
      for (const specifier of declaration.specifiers) {
        if (specifier.importKind === 'type') continue
        if (specifier.type !== 'ImportSpecifier') {
          context.report({ node: specifier, message: 'Use a named import from chain operations.' })
          continue
        }
        if ((specifier.imported.name ?? specifier.imported.value) !== 'defineChainCapabilities')
          continue
        const binding = bindings.find(variable => variable.name === specifier.local.name)
        for (const { identifier } of binding.references) {
          const call = identifier.parent
          const kind =
            call.type === 'CallExpression' && call.callee === identifier
              ? staticString(call.arguments[0], context.sourceCode)
              : undefined
          if (registrationLayers.get(kind) !== layer) {
            context.report({
              node: identifier,
              message:
                'Register chain capabilities directly in the layer that owns the capability kind.'
            })
          }
        }
      }
      return
    }
    if (
      declaration.type === 'ExportNamedDeclaration' &&
      declaration.specifiers.every(
        specifier =>
          specifier.exportKind === 'type' ||
          (specifier.local.name ?? specifier.local.value) !== 'defineChainCapabilities'
      )
    )
      return
    context.report({
      node: declaration,
      message: 'Import defineChainCapabilities by name and register it in its owning layer.'
    })
  }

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
    const targetEntry = modulePath(target)
    const targetModule = targetEntry.replace(/\/index$/, '')
    const declaration =
      node.parent.type === 'TSExternalModuleReference' ? node.parent.parent : node.parent
    const runtimeReference = !isTypeOnlyReference(declaration)
    if (targetEntry === operationsModule) checkRegistration(declaration)
    const [targetLayer, domain] = target.split('/')
    if (forbidden(layer, target)) {
      context.report({ node, message: `The ${layer} layer must not reference ${target}.` })
    } else if (publicChains && isTransactionExecution(targetModule)) {
      context.report({ node, message: `Keep signing and broadcast execution out of ${entry}.` })
    } else if (
      runtimeReference &&
      (((transfer || readers) && transactionSigning.test(targetModule)) ||
        (blocksSubmission && transactionSubmission.test(targetModule)) ||
        ((layer === 'popup' || publicChains || blocksSubmission) && targetModule === rawBroadcast))
    ) {
      context.report({ node, message: `Keep signing and broadcast execution out of ${entry}.` })
    }
    if (
      runtimeReference &&
      ((publicConsumer &&
        (targetModule === transferAdapters || familyTransferCapability.test(targetModule))) ||
        (layer === 'popup' &&
          targetModule === coreAddresses &&
          referencesRuntimeExport(declaration, 'addressAdapters')) ||
        (publicConsumer &&
          targetModule === 'services/chains/zcash/zcash-transfer' &&
          ['buildZcashTransaction', 'sendZcashTransaction'].some(method =>
            referencesRuntimeExport(declaration, method)
          )))
    ) {
      context.report({ node, message: publicChainMessage })
    }
    if (
      runtimeReference &&
      layer === 'background' &&
      targetModule === signingAdapters &&
      entry !== trustedChainEntry
    ) {
      context.report({ node, message: 'Use getTrustedChainAdapter for signing.' })
    }
    if (publicConsumer && !deviceHandoffs.has(entry)) {
      if (
        /^services\/chains\/[\w-]+\/[\w-]+-wallet-client$/.test(targetModule) ||
        (layer === 'popup' && targetModule === 'services/chains/wallet-runtime-client')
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
            message: publicChainMessage
          })
      }
    }
    if (layer === 'popup') {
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
      if (obsoleteAdapterEntry.test(entry)) {
        context.report({ node, message: 'Use the capability-specific chain adapter entry points.' })
      }
      if (contract) {
        for (const declaration of node.body) {
          if (!isContractDeclaration(declaration)) {
            context.report({
              node: declaration,
              message:
                'Chain contracts must contain only type declarations and type-only imports or exports.'
            })
          }
        }
      }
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
  for (const boundary of [...restrictedLayers.keys(), publicChainEntry]) {
    const roots = [...graph.keys()].filter(file =>
      boundary === publicChainEntry
        ? modulePath(file) === publicChainEntry
        : file.startsWith(`${boundary}/`)
    )
    const seen = new Set(roots)
    const queue = roots.map(file => [file])
    for (const chain of queue) {
      for (const target of graph.get(chain.at(-1)) ?? []) {
        if (seen.has(target)) continue
        seen.add(target)
        if (forbidden(boundary, target)) {
          if (chain.length > 1) violations.push([...chain, target])
        } else if (graph.has(target)) queue.push([...chain, target])
      }
    }
  }
  return violations
}
