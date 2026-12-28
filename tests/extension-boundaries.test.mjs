import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ESLint } from 'eslint'
import { extensionBoundaries, indirectViolations } from '../scripts/lib/extension-boundaries.mjs'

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
    ['types/test.d.ts', "export type Result = import('../background/index').Result"],
    ['ports/test.ts', "export * from '@/popup/pages'"],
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
    ['popup/test.ts', "import { transferAdapters } from '@/services/chains/transfer-adapters'"],
    [
      'popup/test.ts',
      "import { type EvmTransferReview, EvmWalletClientError } from '@/services/chains/evm/evm-wallet-client'"
    ],
    [
      'core/test.ts',
      "import '@/lib/fetch/errors'; const document = { version: 1 }; document.version"
    ],
    ['services/workflows/test.ts', "import '../swap'; import '../shield'; import '@/lib/fetch'"],
    ['background/test.ts', "const name = 'wallet'; import(`@/services/${name}`)"],
    ['background/test.ts', "import.meta.glob('./wallet/v1-to-v2-migration.ts')"]
  ]) {
    assert.deepEqual(await rules(file, source), [], `${file}: ${source}`)
  }
})

test('shared workflows dispatch by capability but can still verify account and chain identity', async () => {
  for (const [file, source] of [
    [
      'popup/hooks/useSwapFormNetworkFee.ts',
      "const next = 'newchain'; if (source?.family === next) submit()"
    ],
    ['background/bootstrap/startup.ts', "switch (family) { case 'newchain': start(); break }"],
    [
      'services/portfolio/unified-portfolio-coordinator.ts',
      "if ('newchain' !== scope['chainFamily']) read()"
    ]
  ]) {
    assert.ok((await rules(file, source)).includes(boundary))
    assert.deepEqual(
      await rules(file, 'if (scope.family === account.family) adapters[scope.family].read()'),
      []
    )
  }
  assert.deepEqual(
    await rules('core/chains/newchain/validate.ts', "if (scope.family !== 'newchain') reject()"),
    []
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
