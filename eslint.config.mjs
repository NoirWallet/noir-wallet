import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const extension = 'packages/extension/src'
const extensionRoot = fileURLToPath(new URL(`${extension}/`, import.meta.url))
const restrictedLayers = new Map([
  ['core', ['services', 'infrastructure', 'store', 'popup', 'background']],
  ['infrastructure', ['services', 'store', 'popup', 'background']],
  ['popup', ['background']],
  ['background', ['popup']],
  ['services', ['popup', 'background']],
  ['store', ['services', 'popup', 'background']],
  ['lib', ['services', 'store', 'popup', 'background']]
])
const layersWithoutServices = new Set(['core', 'popup', 'background'])
const restrictedServiceDomains = new Map([
  ['swap', ['shield', 'workflows']],
  ['shield', ['swap', 'workflows']]
])

function staticString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral') {
    let value = node.quasis[0].value.cooked
    for (const [index, expression] of node.expressions.entries()) {
      const part = staticString(expression)
      if (part === undefined) return undefined
      value += part + node.quasis[index + 1].value.cooked
    }
    return value
  }
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left)
    const right = staticString(node.right)
    if (left !== undefined && right !== undefined) return left + right
  }
}

function extensionModulePath(specifier, filename) {
  if (specifier.startsWith('#')) return undefined
  const [path] = specifier.split(/[?#]/, 1)
  if (path.startsWith('@/')) return resolve(extensionRoot, path.slice(2))
  if (path.startsWith('src/')) return resolve(extensionRoot, path.slice(4))
  if (path.startsWith('/src/')) return resolve(extensionRoot, path.slice(5))
  if (path.startsWith('./') || path.startsWith('../') || path === '.' || path === '..') {
    return resolve(dirname(filename), path)
  }
  if (isAbsolute(path)) return resolve(path)
}

const directLayerReferences = {
  meta: {
    messages: {
      reference: 'The {{from}} layer must not reference the {{to}} layer directly.',
      servicesDirectory: 'Use the top-level services layer instead of a services directory inside {{layer}}.'
    }
  },
  create(context) {
    const filename = context.physicalFilename
    const [layer, ...directories] = relative(extensionRoot, dirname(filename)).split(sep)
    const forbidden = restrictedLayers.get(layer)
    if (!forbidden) return {}

    function checkReference(node) {
      const specifier = staticString(node)
      if (specifier === undefined) return
      const target = extensionModulePath(specifier, filename)
      if (!target) return
      const [targetLayer, domain] = relative(extensionRoot, target).split(sep)
      if (forbidden.includes(targetLayer)) {
        context.report({ node, messageId: 'reference', data: { from: layer, to: targetLayer } })
      }
      if (layer !== 'services' || targetLayer !== 'services') return
      const from = directories[0]
      if (from === 'clients' ? domain !== 'clients' : restrictedServiceDomains.get(from)?.includes(domain)) {
        context.report({
          node,
          messageId: 'reference',
          data: { from: `services/${from}`, to: `services/${domain}` }
        })
      }
    }

    return {
      Program(node) {
        if (layersWithoutServices.has(layer) && directories.includes('services')) {
          context.report({ node, messageId: 'servicesDirectory', data: { layer } })
        }
      },
      'ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression, TSImportType':
        node => checkReference(node.source),
      TSExternalModuleReference: node => checkReference(node.expression),
      "CallExpression[callee.name='require'], CallExpression[callee.object.name='require'][callee.property.name='resolve']":
        node => checkReference(node.arguments[0])
    }
  }
}
const networkExceptions = [
  `${extension}/lib/fetch/index.ts`,
  `${extension}/infrastructure/generated/**`
]
const restrictedNetworkGlobals = [
  { name: 'fetch', message: 'Use request from @/lib/fetch.' },
  { name: 'XMLHttpRequest', message: 'Use request from @/lib/fetch.' }
]
const beacon = {
  selector:
    "MemberExpression[object.type='MemberExpression'][object.object.name=/^(globalThis|self|window)$/]:matches([object.property.name='navigator'], [object.property.value='navigator']):matches([property.name='sendBeacon'], [property.value='sendBeacon'])",
  message: 'Use request from @/lib/fetch.'
}

function restrictModule(pattern, message, names) {
  const source = `/${pattern.replaceAll('/', '\\x2f')}/`
  const match = `[source.value=${source}]`
  const selector = [
    `:matches(ImportExpression, ExportAllDeclaration)${match}`,
    `ImportExpression[source.quasis.length=1][source.quasis.0.value.cooked=${source}]`,
    `CallExpression[callee.name='require'][arguments.0.value=${source}]`,
    names
      ? `:matches(ImportDeclaration, ExportNamedDeclaration)${match} > :matches(ImportNamespaceSpecifier, ImportSpecifier[imported.name=/${names}/], ExportSpecifier[local.name=/${names}/])`
      : `:matches(ImportDeclaration, ExportNamedDeclaration)${match}`
  ]
  return { selector: selector.join(', '), message }
}

const ledgerSdk = restrictModule('^@ledgerhq/', 'Use the Ledger adapter in @/lib/ledger.')
const keystoneSdk = restrictModule(
  '^(@keystonehq/|@ngraveio/bc-ur([/?#]|$))',
  'Use the Keystone adapter in @/lib/keystone.'
)
const moduleEnd = '([.][jt]sx?)?([?#].*)?$'
const signingMessage = 'Use the shared signing flow and signingAdapter instead of a vendor signer.'
const signing = [
  restrictModule(
    '(^|/)(ledger-signing-coordinator|keystone-evm-message-signing|ledger-bitcoin-dapp-review|' +
      'ledger-signing-client|ledger-approval-device|keystone-transfer-adapters|' +
      'ledger/(device|evm|bitcoin|near|solana)|keystone/(ur|bitcoin-psbt-ur|ethereum-ur))' +
      moduleEnd,
    signingMessage
  ),
  restrictModule(
    '(^|/)keystone(/index)?' + moduleEnd,
    signingMessage,
    '^(create(PcztUR|BitcoinPsbtUR|KeystoneEthereumSign)|parse(Signed|KeystoneEthereumSignature))'
  )
]
const upgradeEntry = restrictModule(
  '(^|/)v1-to-v2-migration' + moduleEnd,
  'Keep the V1 upgrade optional. Only Background loads it via import.meta.glob.'
)
const legacyMessage = 'Use V2 wallet services. V1 inventory belongs in v1-to-v2-migration.ts.'
const legacy = [
  restrictModule(
    '(^|/)(v1-metadata-discovery|legacy-wallet-data-migration|(mixed-)?retained-v1-[^/]+|' +
      'keystone-hardware-migration-coordinator|hardware-credential-reconciliation|' +
      'migrations(/index)?)' +
      moduleEnd,
    legacyMessage
  ),
  restrictModule(
    '(^|/)migration(/index)?' + moduleEnd,
    legacyMessage,
    '^((Mixed)?RetainedV1|KeystoneHardwareMigration|reconcileActiveHardwareCredentials)'
  )
]

const sharedSigning = [ledgerSdk, keystoneSdk, ...signing, ...legacy]
const business = [
  ...sharedSigning,
  restrictModule(
    '(^|/)ledger-wallet-session' + moduleEnd,
    'Use runWalletConfirm from @/services/hardware/wallet-signing instead of a Ledger session.'
  )
]
const signRoute = String.raw`/(^|\x2f)((ledger|evm|bitcoin)-sign|hardware\x2fsign)([?#]|$)/`
const hardwareFlow = [
  {
    selector:
      ':matches(BinaryExpression[operator=/^(!=|==)=?$/], SwitchCase) > ' +
      ':matches(Literal[value=/^(ledger|keystone)$/], TemplateLiteral[quasis.length=1][quasis.0.value.cooked=/^(ledger|keystone)$/])',
    message: 'Use hardwareOperations or the shared signing flow instead of branching on vendor.'
  },
  {
    selector:
      `:matches(Literal[value=${signRoute}], TemplateElement[value.cooked=${signRoute}])` +
      ":not(CallExpression[callee.name='isOwnExtensionRouteSender'] > Literal)" +
      ":not(JSXAttribute[name.name='path'] > Literal)",
    message: 'Use the shared hardware signing launcher instead of building a signing route.'
  }
]

function boundaries(files, ...restrictions) {
  return {
    files: files.map(path => `${extension}/${path}`),
    rules: { 'no-restricted-syntax': ['error', beacon, upgradeEntry, ...restrictions] }
  }
}

/**
 * Share basic checks across the extension; types and unused bindings are handled by tsc.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-dev/**',
      '**/e2e-dist/**',
      '**/node_modules/**',
      '**/*.d.ts',
      `!${extension}/{core,infrastructure,popup,background,services,store,lib}/**/*.d.ts`,
      `${extension}/infrastructure/generated/**/*.d.ts`,
      `${extension}/lib/wasm-pkg/**`,
      'eslint.config.mjs'
    ]
  },
  {
    files: ['packages/extension/src/**/*.{js,jsx,ts,tsx}'],
    ignores: networkExceptions,
    languageOptions: {
      globals: { self: 'readonly', window: 'readonly' }
    },
    rules: {
      'no-restricted-globals': ['error', { globals: restrictedNetworkGlobals, checkGlobalObject: true }],
      'no-restricted-properties': [
        'error',
        {
          object: 'navigator',
          property: 'sendBeacon',
          message: 'Use request from @/lib/fetch.'
        }
      ]
    }
  },
  {
    files: [`${extension}/core/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}`],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            ...restrictedNetworkGlobals,
            { name: 'chrome', message: 'Keep browser access in an adapter outside core.' }
          ],
          checkGlobalObject: true
        }
      ]
    }
  },
  boundaries(['**/*.{js,jsx,ts,tsx}'], ...business),
  {
    files: [`${extension}/{core,infrastructure,popup,background,services,store,lib}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}`],
    languageOptions: { parser: tseslint.parser },
    plugins: { architecture: { rules: { 'direct-layer-references': directLayerReferences } } },
    rules: { 'architecture/direct-layer-references': 'error' }
  },
  {
    ...boundaries(
      [
        '{background,popup,store,services}/**/*.{js,jsx,ts,tsx}',
        'core/{services,dapp,transactions,chains}/**/*.{js,jsx,ts,tsx}',
        'infrastructure/{chains,transactions}/**/*.{js,jsx,ts,tsx}'
      ],
      ...business,
      ...hardwareFlow
    ),
    ignores: [
      `${extension}/popup/pages/account/list/**/*.{ts,tsx}`,
      `${extension}/popup/pages/account/detail/**/*.{ts,tsx}`,
      `${extension}/popup/components/near/near-account-ui-model.ts`,
      `${extension}/infrastructure/chains/near/discovery/index.ts`
    ]
  },
  boundaries(['services/hardware/wallet-signing.ts'], ...sharedSigning),
  boundaries(['lib/ledger/**'], keystoneSdk, ...legacy),
  boundaries(['lib/keystone/**'], ledgerSdk, ...legacy),
  boundaries(
    [
      'background/index.ts',
      'background/messaging/handlers/pre-init.ts',
      'background/messaging/handlers/hardware.ts',
      'background/bootstrap/device-interactions.ts'
    ],
    ledgerSdk,
    keystoneSdk,
    ...legacy,
    ...hardwareFlow
  ),
  boundaries(
    [
      'background/hardware/**',
      'popup/{pages,components}/hardware/**',
      'services/hardware/{ledger,keystone}-*.ts',
      'infrastructure/keyring/*-device-adapter.ts'
    ],
    ledgerSdk,
    keystoneSdk,
    ...legacy
  ),
  boundaries(
    [
      'background/wallet/v1-to-v2-migration.ts',
      'infrastructure/persistence/migrations/**',
      'infrastructure/keyring/migration/{index,*retained-v1-*,keystone-hardware-migration-coordinator,hardware-credential-reconciliation}.ts'
    ],
    ledgerSdk,
    keystoneSdk,
    ...signing
  ),
  {
    files: networkExceptions,
    rules: { 'no-restricted-syntax': ['error', upgradeEntry, ...business] }
  },
  {
    files: ['packages/extension/src/**/*.{ts,tsx}', 'packages/bsc-trade/src/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true }
      }
    },
    rules: {
      'no-debugger': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }]
    }
  },
  {
    files: [
      'packages/extension/src/lib/ledger/**/*.ts',
      'packages/extension/src/core/wallet/ledger-hardware-credential.ts',
      'packages/extension/src/core/keyring/protocol/ledger-signing.ts',
      'packages/extension/src/background/ledger-*.ts',
      'packages/extension/src/infrastructure/keyring/ledger-*.ts',
      'packages/extension/src/infrastructure/keyring/multichain/ledger-*.ts',
      'packages/extension/src/services/hardware/ledger-*.ts',
      'packages/extension/src/popup/pages/hardware/Ledger*.tsx',
      'packages/extension/src/popup/pages/hardware/ledger-*.ts'
    ],
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'prefer-const': 'error'
    }
  },
  {
    files: ['packages/extension/src/store/{price,balance}/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['@/popup/**', '**/popup/**'] }]
    }
  },
  {
    files: ['packages/extension/src/services/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['@/popup/**', '**/popup/**', '@/background/**', '**/background/**'] }
      ]
    }
  },
  {
    files: ['packages/extension/src/popup/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true }
      },
      globals: {
        ...globals.browser,
        chrome: 'readonly'
      }
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@/services/market/**',
            '@/services/balance/**',
            '**/services/market/**',
            '**/services/balance/**',
            '@/store/price/**',
            '@/store/balance/**'
          ]
        }
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-undef': 'off'
    }
  }
)
