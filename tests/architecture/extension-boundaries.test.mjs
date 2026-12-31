import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ESLint } from 'eslint'
import { extensionBoundaries, indirectViolations } from '../../scripts/lib/extension-boundaries.mjs'

const eslint = new ESLint()
const boundary = 'architecture/direct-layer-references'

async function rules(file, source, checker = eslint) {
  const [result] = await checker.lintText(source, { filePath: `packages/extension/src/${file}` })
  assert.equal(result.fatalErrorCount, 0, result.messages[0]?.message)
  return result.messages.map(message => message.ruleId)
}

test('runtime and contract boundaries cover aliases, type references and static loaders', async () => {
  for (const [file, source] of [
    ['core/test.ts', "import type { Quote } from '@/services/swap'"],
    ['core/test.ts', "import type { WebWallet } from '@/wasm/zcash/zcash_wallet_wasm'"],
    ['popup/test.ts', "import('../wasm/multichain/wallet_wasm.js')"],
    ['types/test.d.ts', "export type Result = import('../background/index').Result"],
    ['core/keyring/ports/test.ts', "export * from '@/popup/pages'"],
    ['ports/test.ts', 'export interface Repository {}'],
    ['services/test.ts', "import '@/popup/pages'"],
    ['store/price/test.ts', "export { get } from '../../background/index'"],
    ['lib/test.mjs', "require.resolve('../services/' + 'api')"],
    ['infrastructure/test.ts', "import client = require('@/services/api')"],
    ['popup/test.ts', "const base = '@/background' as const; import(`${base}/index`)"],
    ['background/test.ts', "import('../popup/pages' as const)"],
    ['core/test.ts', 'import(unknownPath)'],
    ['core/test.ts', "import.meta.glob('../services/**/*.ts')"],
    ['popup/pages/services/test.ts', 'export {}'],
    ['services/shield/test.ts', "import '@/services/swap/router'"],
    ['services/chains/test.ts', "export type { Quote } from '../swap/router'"],
    ['services/swap/test.ts', 'window.close()'],
    ['services/dapp/test.ts', 'document.activeElement'],
    ['store/test.ts', 'setInterval(refresh, 1000)'],
    ['store/test.ts', 'globalThis.setInterval(refresh, 1000)'],
    ['services/clients/test.ts', "import '@/services/workflows'"],
    ['core/test.ts', "import { request } from '../lib/fetch/index.ts'"],
    ['popup/test.ts', "import '@/services/api/noir-api-client'"],
    [
      'popup/test.ts',
      "import { evmWalletClient as wallet } from '@/services/chains/evm/evm-wallet-client'"
    ],
    ['popup/test.ts', "export * from '../services/chains/wallet-runtime-client'"],
    ['popup/test.ts', "import('../services/chains/near/near-wallet-client')"],
    ['popup/test.ts', "import '@/services/chains/transaction-signing'"],
    ['popup/test.ts', "import '../services/chains/near/near-transfer-orchestrator'"],
    ['popup/test.ts', "import '@/infrastructure/chains/base64-transaction-adapter'"],
    ['popup/test.ts', "require('@/infrastructure/chains/evm/evm-transaction-network-adapter')"],
    ['core/test.ts', "import 'react/jsx-runtime'"],
    ['services/test.ts', "import { useState } from 'react'"],
    ['infrastructure/test.tsx', 'const view = <div />'],
    ['popup/test.ts', "import('../services/market/lookup')"],
    ['popup/test.ts', "import '../store/price/../balance/index?raw'"]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], `${file}: ${source}`)
  }
})

test('public projections, pure helpers and trusted runtime wiring remain available', async () => {
  for (const [file, source] of [
    ['popup/test.tsx', "import 'react'; import '@/services/market'; import '../store/balance'"],
    ['popup/test.ts', "import '@/services/chains'"],
    ['background/test.ts', "import '@/background/chains'"],
    ['infrastructure/test.ts', "import '@/wasm/multichain/wallet_wasm.js'"],
    [
      'popup/test.ts',
      "import { type NearTransferReview, NearWalletClientError } from '@/services/chains/near/near-wallet-client'"
    ],
    [
      'core/test.ts',
      "import '@/lib/fetch/errors'; const document = { version: 1 }; document.version"
    ],
    ['services/workflows/test.ts', "import '../swap'; import '../shield'; import '@/lib/fetch'"],
    [
      'services/chains/test.ts',
      "import type { QuoteDepositInput } from '@/core/chains/contracts/quote-deposit'"
    ],
    ['services/test.ts', 'function read(document) { return document.body }'],
    ['store/test.ts', 'document.addEventListener("visibilitychange", update)'],
    ['popup/test.ts', 'setInterval(refresh, 1000); window.close()'],
    ['background/test.ts', "const name = 'wallet'; import(`@/services/${name}`)"],
    ['background/test.ts', "import.meta.glob('./wallet/v1-to-v2-migration.ts')"]
  ]) {
    assert.deepEqual(await rules(file, source), [], `${file}: ${source}`)
  }
})

test('chain implementation tables stay behind the public entry', async () => {
  for (const [file, source] of [
    ['popup/test.ts', "import { transferAdapters } from '@/services/chains/transfer-adapters'"],
    [
      'popup/test.ts',
      "import { addressAdapters as adapters } from '../core/chains/registry/addresses'"
    ],
    [
      'popup/test.ts',
      "export { addressAdapters as adapters } from '@/core/chains/registry/addresses'"
    ],
    ['popup/test.ts', "export * from '@/core/chains/registry/addresses'"],
    ['popup/test.ts', "import * as addresses from '@/core/chains/registry/addresses'"],
    ['popup/test.ts', "require('@/services/chains/newchain/newchain-transfer-capability')"],
    ['services/send/test.ts', "import('../chains/near/near-transfer-capability')"],
    [
      'services/swap/test.ts',
      "import { nearWalletClient } from '../chains/near/near-wallet-client'"
    ],
    [
      'popup/test.ts',
      "export { sendZcashTransaction as send } from '@/services/chains/zcash/zcash-transfer'"
    ],
    ['background/dapp/test.ts', "import { dappSigningAdapters } from './signing-adapters'"],
    ['services/send/test.ts', "export * from '../chains/transfer-adapters.js'"],
    [
      'services/send/test.ts',
      "import { type Transfer, transferAdapters } from '../chains/transfer-adapters'"
    ],
    ['services/swap/test.ts', "const entry = '../chains/transfer-adapters'; import(entry)"]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], `${file}: ${source}`)
  }
  for (const [file, source] of [
    ['services/chains/index.ts', "import { transferAdapters } from './transfer-adapters'"],
    [
      'background/chains/index.ts',
      "import { dappSigningAdapters } from '../dapp/signing-adapters'"
    ],
    [
      'services/send/test.ts',
      "import { NearWalletClientError } from '../chains/near/near-wallet-client'"
    ],
    ['services/chains/example/test.ts', "import { transferAdapters } from '../transfer-adapters'"],
    ['services/chains/transfer-adapters.ts', "import './newchain/newchain-transfer-capability'"],
    [
      'services/send/test.ts',
      "import type { transferAdapters } from '../chains/transfer-adapters'"
    ],
    [
      'services/send/test.ts',
      "export type { transferAdapters } from '../chains/transfer-adapters'"
    ],
    [
      'services/send/test.ts',
      "import { type transferAdapters } from '../chains/transfer-adapters'"
    ],
    [
      'services/account/test.ts',
      "import { addressAdapters } from '@/core/chains/registry/addresses'"
    ],
    [
      'popup/test.ts',
      "import type { transferAdapters } from '@/services/chains/transfer-adapters'"
    ],
    [
      'popup/test.ts',
      "import { type addressAdapters, getAccountAddress } from '@/core/chains/registry/addresses'"
    ]
  ]) {
    assert.deepEqual(await rules(file, source), [], `${file}: ${source}`)
  }
})

test('shared workflows dispatch by capability but can still verify account and chain identity', async () => {
  for (const [file, source] of [
    ['services/send/transfer-maximum.ts', "if (source.chainId.startsWith('eip155:')) estimate()"],
    ['popup/pages/send/hooks/use-public-send-fee.ts', "if (source.family === 'near') quote()"],
    [
      'popup/pages/send/cross-chain-send-adapter.tsx',
      "const { family: kind } = source; if (kind === 'evm') preview()"
    ],
    [
      'background/wallet/software-network-metadata.ts',
      "switch (family) { case 'newchain': derive() }"
    ],
    [
      'popup/hooks/useSwapFormNetworkFee.ts',
      "const next = 'newchain'; if (source?.family === next) submit()"
    ],
    ['background/account/account-networks.ts', "if (chain.family === 'bitcoin') derive()"],
    ['background/bootstrap/startup.ts', "switch (family) { case 'newchain': start(); break }"],
    ['core/chains/registry/operations.ts', "if (family! === 'evm') select()"],
    ['background/bootstrap/chain-runtime.ts', "switch (chain.family) { case 'near': start() }"],
    ['background/chains/index.ts', "switch (chain.family) { case 'newchain': start() }"],
    ['services/chains/index.ts', "if (scope.family === 'newchain') prepare()"],
    ['services/chains/transfer-adapters.ts', "if ('bitcoin' === scope.family) prepare()"],
    ['background/dapp/signing-adapters.ts', "if (active['chainFamily'] !== 'solana') sign()"],
    [
      'services/portfolio/unified-portfolio-coordinator.ts',
      "if ('newchain' !== scope['chainFamily']) read()"
    ]
  ]) {
    assert.ok((await rules(file, source)).includes(boundary), file)
  }
  assert.deepEqual(
    await rules(
      'services/chains/index.ts',
      'if (scope.family === account.family) adapters[scope.family].read()'
    ),
    []
  )
  assert.deepEqual(
    await rules('core/chains/newchain/validate.ts', "if (scope.family !== 'newchain') reject()"),
    []
  )
})

test('shared pages use public capabilities and shared background workflows use registered runtimes', async () => {
  const fee = 'popup/pages/send/hooks/use-public-send-fee.ts'
  const page = 'popup/pages/send/cross-chain-send-adapter.tsx'
  const metadata = 'background/wallet/software-network-metadata.ts'
  const runtime =
    "import { backgroundZcashWalletRuntime as runtime } from '../chains/zcash/zcash-wallet-runtime'"
  for (const [file, source] of [
    [fee, "import { previewFeeZats } from '@/core/zcash/fee-policy'"],
    [fee, "import model, { getNearBatchNetworkFee as fee } from '@/services/swap/swap-page-model'"],
    [page, "import('@/services/chains/newchain/estimate')"],
    [page, "export { estimate as preview } from '@/infrastructure/chains/evm'"],
    [metadata, runtime],
    [metadata, "require('../chains/newchain/newchain-runtime')"]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], source)
  }
  for (const [file, source] of [
    [fee, "import { type EvmFeeSelection } from '@/core/chains/evm/fee-selection'"],
    [
      fee,
      "import { type NearFee, getPreparedSwapNetworkFee } from '@/services/swap/swap-page-model'"
    ],
    [
      page,
      "import { getChainAdapter } from '@/services/chains'; if (source.family !== account.family) reject()"
    ],
    [page, "import { NearWalletClientError } from '@/services/chains/near/near-wallet-client'"],
    [
      'popup/pages/near/access-keys/page.tsx',
      "import { read } from '@/services/chains/near/access-keys'"
    ],
    [metadata, "import type { Runtime } from '../chains/zcash/zcash-wallet-runtime'"],
    ['background/bootstrap/chain-runtime.ts', runtime]
  ]) {
    assert.deepEqual(await rules(file, source), [], source)
  }
})

test('shared transaction models keep chain details in dedicated types', async () => {
  const maximum = 'services/send/transfer-maximum.ts'
  const transaction = 'core/transactions/domain/transaction.ts'
  for (const [file, source] of [
    [maximum, 'interface TransferMaximum { readonly evmFeeEstimate?: Estimate }'],
    [maximum, 'function prepare(input: { bitcoinAddressType?: string }) {}'],
    [transaction, "type TransactionIntent = { 'nearAction'?: Action }"],
    [transaction, 'type Review = Readonly<{ solanaFee?: Fee }>']
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], source)
  }
  for (const [file, source] of [
    [maximum, 'interface TransferMaximum { feeSelection?: EvmFeeSelection; nearby?: boolean }'],
    [transaction, 'interface EvmTransaction { evmFeeEstimate?: Estimate }'],
    [transaction, "type Intent = { family: 'near'; nearAction?: Action } | { family: 'evm' }"],
    ['core/chains/contracts/quote-deposit.ts', 'interface Deposit { nearIntentsBinding?: Binding }']
  ]) {
    assert.deepEqual(await rules(file, source), [], source)
  }
})

test('quote transfers are available only to internal chain and swap consumers', async () => {
  const quoteTransfers = '@/services/chains/quote-transfers'
  const importQuote = `import { prepareQuote } from '${quoteTransfers}'`
  for (const [file, source] of [
    ['popup/example.ts', importQuote],
    ['popup/example.ts', `export type { Quote } from '${quoteTransfers}'`],
    ['background/example.ts', `import('${quoteTransfers}')`],
    ['services/send/example.ts', importQuote],
    ['services/chains/index.ts', importQuote],
    ['services/swap/index.ts', `export * from '${quoteTransfers}'`],
    ['services/chains/bridge.ts', `${importQuote}; export { prepareQuote as prepare }`]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], `${file}: ${source}`)
  }
  for (const file of ['services/chains/internal.ts', 'services/swap/rhea/review.ts']) {
    assert.deepEqual(await rules(file, `${importQuote}; prepareQuote()`), [])
  }
})

test('send availability uses registered capabilities while EVM settings keep their own policy', async () => {
  const app = 'popup/app.tsx'
  const sendFamily = 'services/send/send-family.ts'
  for (const [file, source] of [
    [
      app,
      'const multichainSendEnabled = resolveNearFeatureRuntimePolicy(flags).newOperationsEnabled'
    ],
    [
      app,
      `import { resolveEvmFeatureRuntimePolicy as resolvePolicy } from '@/config/multichain-feature-flags'
      const multichainSendEnabled = resolvePolicy(flags).newOperationsEnabled`
    ],
    [app, "const multichainSendEnabled = isChainFamilyEnabled('evm', flags)"],
    [app, "const multichainSendEnabled = flags.includes('chain.near')"],
    [app, 'const multichainSendEnabled = flags.includes(EVM_CHAIN_FEATURE_FLAG)'],
    [
      sendFamily,
      "export function isMultichainSendEnabled(flags: string) { return ['near'].some(family => isChainFamilyEnabled(family, flags)) }"
    ],
    [
      sendFamily,
      "const isMultichainSendEnabled = () => ADAPTER_FAMILIES.some(family => family !== 'bitcoin')"
    ]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], source)
  }
  assert.deepEqual(
    await rules(
      app,
      `const multichainSendEnabled = isMultichainSendEnabled(flags)
      const evmNetworkSettingsEnabled = resolveEvmFeatureRuntimePolicy(flags).networkSettingsEnabled`
    ),
    []
  )
  assert.deepEqual(
    await rules(
      sendFamily,
      `export function isMultichainSendEnabled(flags: string) {
        return ADAPTER_FAMILIES.some(family => isSendFamily(family) && isChainFamilyEnabled(family, flags))
      }`
    ),
    []
  )
})

test('shared Send and Shield UI dispatch through registered capabilities', async () => {
  const form = 'popup/components/transaction/NetworkSendForm.tsx'
  const configured = 'popup/components/transaction/ConfiguredSendTransfer.tsx'
  const transfer = 'popup/hooks/useSendTransfer.tsx'
  const review = 'popup/hooks/useSendReview.ts'
  const shield = 'popup/pages/shield/form.tsx'
  for (const [file, source] of [
    [form, "switch (selection.chain.chain.family) { case 'solana': break }"],
    [configured, "if ('eip155' === chain.namespace) prepare()"],
    [transfer, "const { chainId: id } = input; if (id.startsWith('bip122:')) send()"],
    [review, "const { family: kind } = config; if (['evm', 'near'].includes(kind)) show()"],
    [review, "const custom = ['eip155:1'].includes(intent.chainId)"],
    [shield, "const custom = props.assetId?.startsWith('solana:')"],
    [
      shield,
      "const prefix = 'near:' as const; const id = props.assetId; if (id?.['startsWith'](prefix)) show()"
    ],
    [shield, "if ('eip155:1/slip44:60' === props.sourceAssetId) show()"],
    [
      'popup/components/transaction/NetworkFeeTierPicker.tsx',
      "if (props.chainFamily === 'zcash') show()"
    ]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], `${file}: ${source}`)
  }
  for (const [file, source] of [
    [form, 'const Form = networkSendForms[selection.chain.chain.family]'],
    [configured, 'if (selection.chain.chain.family !== family) reject()'],
    [transfer, 'if (asset.chainId === network.chainId) send()'],
    [transfer, "if (asset.namespace === 'erc20') show()"],
    [review, "if (review.kind === 'near' || label.startsWith('solana:')) show()"],
    [
      shield,
      "if (props.provider === 'near-confidential' && props.assetId?.startsWith('local:')) show()"
    ],
    [shield, 'if (props.assetId?.startsWith(`${chainId}/`)) show()'],
    [
      'popup/components/transaction/network-send-forms.ts',
      "const forms = { solana: props => useStandardSend('solana', props) }"
    ],
    ['popup/hooks/useEvmSendTransfer.tsx', "if (chain.family !== 'evm') reject()"]
  ]) {
    assert.deepEqual(await rules(file, source), [], `${file}: ${source}`)
  }
})

test('shared Max, activity and result flows delegate chain-specific decisions', async () => {
  const maximum = 'core/transactions/transfer-maximum.ts'
  const evidence = 'services/activity/onchain-transfer-activity.ts'
  const references = 'services/activity/activity-transaction-references.ts'
  const result = 'services/activity/onchain-transaction-result.ts'
  const view = 'popup/pages/transactions/onchain-result/utils/view.ts'
  const presentation = 'services/activity/multichain-activity-presentation.ts'
  const detail = 'popup/components/transaction/MultichainActivityDetail.tsx'
  for (const [file, source] of [
    [maximum, "const { family: kind } = input; const budget = kind === 'bitcoin' ? 1.5 : 1"],
    [
      maximum,
      "function getReserve({ family: kind }: Input) { return kind === 'bitcoin' ? 1.5 : 1 }"
    ],
    [
      evidence,
      "function parseEvidence(chainId: string) { const id = chainId; return id?.startsWith('eip155:') }"
    ],
    [
      evidence,
      "function parseEvidence(target: Target) { const { chainNamespace: ns } = target; return ns === 'near' }"
    ],
    [references, "const acceptsReference = target.chainId.startsWith('eip155:')"],
    [result, "switch (result.chainFamily) { case 'bitcoin': break }"],
    [view, "const showConfirmations = ['eip155'].includes(chain.namespace)"],
    [
      presentation,
      'function getActivityRecoveryAction(segment: Segment) { return evmChainIds.includes(segment.target.chainId) }'
    ],
    [
      presentation,
      'function isActivityRecoveryTransition(next: Segment) { return next.target.chainId === bitcoinChainId }'
    ],
    [
      detail,
      "const handleRetryBroadcast = async () => target.chainId['startsWith']('bip' + '122:')"
    ],
    [
      detail,
      "const action = recoveryAction; const retry = 'retry-bitcoin-broadcast'; const selected = retry === action"
    ],
    [
      detail,
      "const recoveryFamily = getAction(); switch (recoveryFamily) { case 'bitcoin': break }"
    ]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], source)
  }
  for (const [file, source] of [
    [maximum, 'if (input.family === account.family) returnBudget()'],
    [references, 'const matchesReference = reference.chainId === target.chainId'],
    [result, "const action = result.status === 'signed' ? 'retry' : 'done'"],
    [view, 'const showConfirmations = resolveDisplayPolicy(chain.family).showConfirmations'],
    [
      evidence,
      'function parseEvidence(chainId: string) { return validHash(chainId, hash) && assetId.startsWith(`${chainId}/`) }'
    ],
    [
      presentation,
      `function getPendingEvmActivityOrigin(segment: Segment) { return evmChainIds.includes(segment.target.chainId) }
      function isActivityRecoveryTransition(next: Segment) { return next.target.chainId === source.target.chainId }`
    ],
    [
      detail,
      `const pendingSwap = protocol.origin.chainId.startsWith('eip155:')
      const handleRetryBroadcast = () => recoveryFamily !== null && resumeBroadcast(recoveryFamily)`
    ]
  ]) {
    assert.deepEqual(await rules(file, source), [], source)
  }
})

test('retired adapter entry points cannot be recreated or referenced', async () => {
  for (const [file, source] of [
    ['core/chains/chain-adapter.ts', 'export type Adapter = object'],
    ['infrastructure/chains/chain-adapters/index.ts', 'export {}'],
    ['core/chains/example.ts', "export type { Adapter } from './chain-adapter.js'"],
    ['services/chains/example.ts', "import('@/infrastructure/chains/chain-adapters/index')"]
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], `${file}: ${source}`)
  }
  assert.deepEqual(await rules('core/chains/bitcoin/chain-adapter.ts', 'export {}'), [])
})

test('chain contract modules contain only type declarations and type-only references', async () => {
  const file = 'core/chains/contracts/transfer.ts'
  assert.deepEqual(
    await rules(
      file,
      `
      import type { Scope } from '../scope'
      import { type Amount } from '../amount'
      interface Request { scope: Scope; amount: Amount }
      export type Transfer = (request: Request) => Promise<void>
      export type { Result } from '../result'
      export { type Outcome } from '../outcome'
      export type * from '../types'
    `
    ),
    []
  )
  for (const source of [
    "import '../scope'",
    "import { Scope } from '../scope'; export type Request = Scope",
    "export * from '../scope'",
    'export const adapter = {}',
    'export function register() {}',
    'export enum Mode { Read }',
    'export declare const adapter: object'
  ]) {
    assert.deepEqual(await rules(file, source), [boundary], source)
  }
})

test('capability registration follows ownership of the declared kind', async () => {
  const registration = `import { defineChainCapabilities as register } from '@/core/chains/registry/operations'`
  for (const [file, kind] of [
    ['core/chains/registry/addresses.ts', 'address'],
    ['core/chains/registry/transactions.ts', 'evidence'],
    ['core/chains/registry/product-chain-definitions.ts', 'product'],
    ['infrastructure/chains/readers.ts', 'read'],
    ['services/account/rpc-adapters.ts', 'rpc'],
    ['services/chains/transfer-adapters.ts', 'transfer'],
    ['background/bootstrap/chain-runtime.ts', 'runtime'],
    ['background/dapp/signing-adapters.ts', 'signing']
  ]) {
    assert.deepEqual(await rules(file, `${registration}; register('${kind}', {})`), [], file)
    assert.deepEqual(
      await rules('popup/example.ts', `${registration}; register('${kind}', {})`),
      [boundary],
      kind
    )
  }
  const productRegistration = "defineChainCapabilities('product', {})"
  assert.deepEqual(
    await rules(
      'core/chains/registry/product-chain-definitions.ts',
      `import { defineChainCapabilities } from './operations'; ${productRegistration}`
    ),
    []
  )
  assert.deepEqual(
    await rules(
      'services/chains/example.ts',
      `import { defineChainCapabilities } from '../../core/chains/registry/operations.js'; ${productRegistration}`
    ),
    [boundary]
  )
  for (const source of [
    `${registration}; register('signing', {})`,
    `${registration}; register(kind, {})`,
    `${registration}; export { register }`,
    "export { defineChainCapabilities as register } from '@/core/chains/registry/operations'",
    "import * as operations from '@/core/chains/registry/operations'; operations.defineChainCapabilities('transfer', {})",
    "import('@/core/chains/registry/operations')"
  ]) {
    assert.deepEqual(await rules('services/chains/example.ts', source), [boundary], source)
  }
  assert.deepEqual(
    await rules(
      'popup/example.ts',
      `
    import { readCapabilities } from '@/core/chains/registry/operations'
    readCapabilities()
  `
    ),
    []
  )
})

test('adapter entry points preserve the trusted signing and broadcast boundary', async () => {
  for (const [file, target] of [
    ['popup/example.ts', 'background/chains'],
    ['services/chains/index.ts', 'background/chains'],
    ['services/chains/index.ts', 'services/chains/transaction-signing'],
    ['services/chains/index.ts', 'services/chains/evm/evm-transfer-orchestrator'],
    ['services/chains/index.ts', 'infrastructure/chains/transaction-broadcast'],
    ['services/chains/index.ts', 'infrastructure/chains/near/near-transaction-network-adapter'],
    ['services/chains/transfer-adapters.ts', 'services/chains/transaction-signing'],
    ['services/chains/transfer-adapters.ts', 'services/chains/evm/evm-transfer-orchestrator'],
    [
      'background/dapp/signing-adapters.ts',
      'infrastructure/chains/near/near-transaction-network-adapter'
    ],
    ['infrastructure/chains/readers.ts', 'infrastructure/keyring/evm-transaction-signing'],
    ['popup/example.ts', 'infrastructure/chains/transaction-broadcast']
  ]) {
    assert.deepEqual(await rules(file, `import '@/${target}'`), [boundary], `${file}: ${target}`)
  }
  for (const [file, target] of [
    ['background/chains/index.ts', 'services/chains/evm/evm-transfer-orchestrator'],
    ['background/chains/index.ts', 'infrastructure/chains/transaction-broadcast'],
    ['services/chains/transfer-adapters.ts', 'services/chains/evm/evm-wallet-client'],
    ['services/chains/evm/evm-transfer-orchestrator.ts', 'services/chains/transaction-signing'],
    ['background/dapp/signing-adapters.ts', 'infrastructure/keyring/evm-transaction-signing'],
    [
      'background/dapp/near/near-dapp-handler.ts',
      'infrastructure/chains/near/near-transaction-network-adapter'
    ]
  ]) {
    assert.deepEqual(await rules(file, `import '@/${target}'`), [], `${file}: ${target}`)
  }
  assert.deepEqual(
    await rules(
      'background/dapp/signing-adapters.ts',
      "import type { NetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'"
    ),
    []
  )
  assert.deepEqual(
    indirectViolations(
      new Map([
        ['popup/example.ts', new Set(['infrastructure/bridge.ts'])],
        ['infrastructure/bridge.ts', new Set(['infrastructure/keyring/evm-transaction-signing.ts'])]
      ])
    ),
    [
      [
        'popup/example.ts',
        'infrastructure/bridge.ts',
        'infrastructure/keyring/evm-transaction-signing.ts'
      ]
    ]
  )
  assert.deepEqual(
    indirectViolations(
      new Map([
        ['services/chains/index.ts', new Set(['services/chains/bridge.ts'])],
        [
          'services/chains/bridge.ts',
          new Set(['services/chains/near/near-transfer-orchestrator.ts'])
        ]
      ])
    ),
    [
      [
        'services/chains/index.ts',
        'services/chains/bridge.ts',
        'services/chains/near/near-transfer-orchestrator.ts'
      ]
    ]
  )
})

test('network, browser storage and hardware signing restrictions compose with architecture rules', async () => {
  for (const [source, rule] of [
    ['fetch(url)', 'no-restricted-globals'],
    ['globalThis.localStorage.getItem(key)', 'no-restricted-globals'],
    ['chrome.storage.local.get(key)', 'no-restricted-globals'],
    ["import '@ledgerhq/hw-app-eth'", 'no-restricted-syntax'],
    ["import '@/lib/ledger/device'", 'no-restricted-syntax']
  ]) {
    assert.ok((await rules('core/test.ts', source)).includes(rule), source)
  }
})

test('a type re-export through a cycle cannot bridge services to Background', async () => {
  const graph = new Map()
  const checker = new ESLint({
    overrideConfigFile: true,
    overrideConfig: extensionBoundaries(graph)
  })
  for (const [file, source] of [
    ['services/test.ts', "import type { Secret } from '@/config/index.ts'"],
    ['config/index.ts', "export * from './bridge.ts'"],
    [
      'config/bridge.ts',
      "import './index.ts'; export type { Secret } from '../background/private.ts'"
    ]
  ]) {
    assert.deepEqual(await rules(file, source, checker), [])
  }
  assert.deepEqual(indirectViolations(graph), [
    ['services/test.ts', 'config/index.ts', 'config/bridge.ts', 'background/private.ts']
  ])
})

test('shared services cannot bridge chain or funding code to provider workflows', () => {
  const graph = new Map([
    ['services/shield/funding.ts', new Set(['services/chains/index.ts'])],
    ['services/chains/index.ts', new Set(['services/send/fees.ts'])],
    ['services/send/fees.ts', new Set(['services/swap/quote.ts'])]
  ])
  assert.deepEqual(indirectViolations(graph), [
    ['services/chains/index.ts', 'services/send/fees.ts', 'services/swap/quote.ts'],
    [
      'services/shield/funding.ts',
      'services/chains/index.ts',
      'services/send/fees.ts',
      'services/swap/quote.ts'
    ]
  ])
})
