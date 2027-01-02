import { test } from 'node:test'
import { expect } from '@playwright/test'

import { BackgroundNearDAppHandler } from '../../../src/background/dapp/near/near-dapp-handler.ts'
import { NativeTransferProviderError } from '../../../src/core/dapp/native-transfer-provider.ts'
import { NearRpcError } from '../../../src/infrastructure/chains/near/near-rpc-types.ts'

const chainId = 'near:testnet'
const address = 'alice.testnet'
const publicKey = `ed25519:${'1'.repeat(32)}`
const incognitoAddress = 'a'.repeat(64)
const incognitoPublicKey = `ed25519:${'2'.repeat(32)}`

function nearCostConfig() {
  return {
    chainId,
    minGasPurchasePriceRaw: '1000000000',
    accountCreationChargeRaw: '0',
    storageAmountPerByteRaw: '10000000000000000000',
    actionReceiptCreation: {
      executionGas: '108059500000',
      sendNotSirGas: '108059500000',
      sendSirGas: '108059500000'
    },
    transfer: {
      executionGas: '115123062500',
      sendNotSirGas: '115123062500',
      sendSirGas: '115123062500'
    },
    createAccount: {
      executionGas: '7200000000000',
      sendNotSirGas: '500000000000',
      sendSirGas: '500000000000'
    },
    addFullAccessKey: {
      executionGas: '101765125000',
      sendNotSirGas: '101765125000',
      sendSirGas: '101765125000'
    },
    functionCall: {
      executionGas: '780000000000',
      sendNotSirGas: '200000000000',
      sendSirGas: '200000000000'
    },
    functionCallPerByte: {
      executionGas: '2171284',
      sendNotSirGas: '2171284',
      sendSirGas: '2171284'
    }
  }
}

function harness({
  approved = true,
  approvals,
  executionIdentity,
  nativeAccounts,
  onApproval,
  accountAmountRaw = '1000000000000000000000000000000',
  accountAmounts,
  accountMissing = false,
  accessKeyNonces,
  authorizationReadFailures,
  costConfigErrors,
  prepareErrors,
  gasStationAvailable,
  fundingTaskStatus,
  broadcastError,
  finishInlinePrompt,
  failConfirm = false,
  lock
} = {}) {
  const calls = []
  let authorized = true
  const pendingApprovals = approvals ? [...approvals] : null
  const pendingAuthorizationFailures = authorizationReadFailures
    ? [...authorizationReadFailures]
    : null
  const pendingCostConfigErrors = costConfigErrors ? [...costConfigErrors] : null
  const pendingPrepareErrors = prepareErrors ? [...prepareErrors] : null
  let approvalCount = 0
  const fundingTaskIntents = []
  const active = {
    context: {
      chainAccount: {
        id: 'chain-account:near:test',
        scope: { keyDomainId: 'key-domain:near:test', accountId: 'account:test', chainId },
        identity: { kind: 'account-identifier', value: address }
      },
      accountIndex: 0,
      publicKey,
      keyDomainSource: { kind: 'software', mnemonicWordCount: 24 }
    },
    reference: { walletId: 'key-domain:near:test', accountId: 'account:test' },
    address,
    publicKey
  }
  const preparedPayloads = new Map()
  const signer = {
    async prepare(keyDomainId, payload) {
      const prepareError = pendingPrepareErrors?.shift()
      if (prepareError) throw prepareError
      const message = payload.kind === 'near-nep413-message' || payload.kind === 'pea-near-message'
      const delegate = payload.kind === 'near-delegate-action'
      const signerId = message
        ? payload.request.accountId
        : delegate
          ? payload.delegateAction.signerId
          : payload.transaction.signerId
      const commandId = `signing-command:near:${message ? 'message' : delegate ? 'delegate' : 'transaction'}:${calls.length + 1}`
      calls.push(['prepare', keyDomainId, payload, commandId])
      preparedPayloads.set(commandId, payload)
      return {
        commandId,
        chainId,
        operation: message ? 'message' : 'transaction',
        summary: {
          chainId,
          operation: message ? 'message' : 'transaction',
          review: { level: 'standard', issues: [] },
          ...(message
            ? {
                schema: 'near.nep413-message.v1',
                fields: { signerId }
              }
            : delegate
              ? {
                  schema: 'near.delegate-action.v1',
                  fields: {
                    signerId,
                    publicKey,
                    items: [
                      {
                        receiverId: payload.delegateAction.receiverId,
                        nonce: payload.delegateAction.nonce,
                        maxBlockHeight: payload.delegateAction.maxBlockHeight,
                        signingHash: `0x${'11'.repeat(32)}`,
                        totalDepositYocto: '0',
                        actions: [{ kind: 'transfer', depositYocto: '1' }]
                      }
                    ]
                  }
                }
              : { schema: 'near.transaction.v1', fields: { signerId } })
        },
        payloadFingerprint: { algorithm: 'sha256', digestHex: '11'.repeat(32) },
        execution: { kind: 'internal' },
        expiresAt: Date.now() + 60_000
      }
    },
    async confirm(keyDomainId, commandId) {
      calls.push(['confirm', keyDomainId, commandId])
      if (failConfirm) throw new Error('Ledger signing failed')
      const prepared = preparedPayloads.get(commandId)
      const signedAddress =
        prepared?.request?.accountId ??
        prepared?.transaction?.signerId ??
        prepared?.delegateAction?.signerId ??
        address
      return commandId.includes(':message:')
        ? {
            kind: 'signature',
            signature: { encoding: 'base64', value: 'AA==' },
            publicKey: 'ed25519:key',
            address: signedAddress
          }
        : {
            kind: 'signed-payload',
            payload: {
              encoding: 'base64',
              value: commandId.includes(':delegate:')
                ? `signed-${prepared?.delegateAction?.receiverId ?? 'delegate'}`
                : 'Ag=='
            },
            ...(commandId.includes(':delegate:') ? {} : { transactionId: 'hash' })
          }
    },
    async cancel(keyDomainId, commandId) {
      calls.push(['cancel', keyDomainId, commandId])
    }
  }
  const handler = new BackgroundNearDAppHandler({
    native: {
      async request(request) {
        calls.push(['native', request])
        if (request.method === 'getAccounts') return nativeAccounts ?? [active.address]
        if (request.method === 'connect') {
          return { address: active.address, publicKey: active.publicKey }
        }
        return 'native-result'
      },
      async notifyAccountsChanged() {},
      async getSessionAccounts() {
        return nativeAccounts ?? [active.address]
      }
    },
    network: { chainId, displayName: 'NEAR Testnet' },
    loadAuthorizedAccount: async () => {
      if (pendingAuthorizationFailures && pendingAuthorizationFailures.shift()) {
        throw new Error('Site connection was revoked')
      }
      if (!authorized) throw new Error('Site connection was revoked')
      return { ...active, authorizationRevision: 1 }
    },
    ...(executionIdentity === undefined ? {} : { resolveExecutionIdentity: executionIdentity }),
    ...(gasStationAvailable === undefined
      ? {}
      : { gasStation: { available: async () => gasStationAvailable } }),
    ...(fundingTaskStatus === undefined
      ? {}
      : {
          readDAppFundingTask: async intentKey => {
            fundingTaskIntents.push(intentKey)
            return { status: fundingTaskStatus }
          }
        }),
    requestApproval: async (_origin, action, data, options) => {
      calls.push(['approval', action, data, options])
      if (onApproval) await onApproval()
      approvalCount += 1
      const decided = pendingApprovals ? pendingApprovals.shift() : { approved }
      return {
        approved: decided?.approved ?? false,
        requestId: `approval:${approvalCount}`,
        ...(finishInlinePrompt === undefined ? {} : { finishInlinePrompt })
      }
    },
    runActiveOperation: lock ?? (operation => operation()),
    signer,
    rpc: {
      async assertExpectedChain() {
        calls.push(['attest'])
      },
      async getAccessKey() {
        calls.push(['accessKey', ...arguments])
        const nonce = accessKeyNonces ? accessKeyNonces.shift() : '7'
        return {
          nonce: nonce ?? '7',
          blockHash: '11111111111111111111111111111111',
          permission: { kind: 'full-access' }
        }
      },
      async getFinalBlock() {
        calls.push(['finalBlock'])
        return {
          hash: '11111111111111111111111111111111',
          height: 100,
          timestampNanosec: '1',
          gasPriceRaw: '1'
        }
      },
      async getAccount() {
        calls.push(['account'])
        if (accountMissing) return null
        return {
          accountId: address,
          amountRaw: accountAmounts ? (accountAmounts.shift() ?? accountAmountRaw) : accountAmountRaw,
          lockedRaw: '0',
          storageUsage: 1000,
          codeHash: '11111111111111111111111111111111',
          blockHash: '11111111111111111111111111111111',
          blockHeight: 100
        }
      },
      async getGasPrice() {
        calls.push(['gasPrice'])
        return '100000000'
      },
      async getNativeTransferCostConfig() {
        calls.push(['costs'])
        if (pendingCostConfigErrors && pendingCostConfigErrors.shift()) {
          throw new Error('NEAR cost config unavailable')
        }
        return nearCostConfig()
      },
      async broadcastSignedTransactionAndWait(transaction) {
        calls.push(['broadcast', transaction])
        if (broadcastError) throw broadcastError
        return { transaction: { hash: 'hash' }, status: { SuccessValue: '' } }
      }
    }
  })
  return {
    handler,
    calls,
    signer,
    fundingTaskIntents,
    revoke: () => (authorized = false)
  }
}

test('returns the active NEAR chain without authorization', async () => {
  const state = harness()
  state.revoke()
  await expect(
    state.handler.request({ method: 'getNetwork', params: [] }, 'https://dapp.example', {})
  ).resolves.toBe(chainId)
  expect(state.calls).toEqual([])
  await expect(
    state.handler.request({ method: 'getNetwork', params: ['mainnet'] }, 'https://dapp.example', {})
  ).rejects.toMatchObject({ code: -32602 })
})

test('signs an OKX-compatible NEAR function-call transaction without broadcasting it', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signTransaction',
        params: [
          {
            receiverId: 'contract.testnet',
            actions: [{ methodName: 'ping', args: { value: '1' }, gas: '1', deposit: '0' }]
          }
        ]
      },
      'https://dapp.example',
      { pageUrl: 'https://dapp.example/sign' }
    )
  ).resolves.toBe('Ag==')
  const payload = state.calls.find(call => call[0] === 'prepare')[2]
  expect(state.calls.find(call => call[0] === 'approval')[2]).toMatchObject({
    faviconPageUrl: 'https://dapp.example/sign'
  })
  expect(payload.transaction).toMatchObject({ nonce: '8', receiverId: 'contract.testnet' })
  expect(state.calls.find(call => call[0] === 'accessKey')).toEqual([
    'accessKey',
    address,
    publicKey
  ])
  expect(payload.transaction.actions[0]).toMatchObject({
    type: 'functionCall',
    methodName: 'ping',
    gas: '1',
    depositYocto: '0'
  })
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('signs a Wallet Selector transfer action without exposing a fixed transfer RPC', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signTransaction',
        params: [
          {
            receiverId: 'recipient.testnet',
            actions: [{ type: 'Transfer', params: { deposit: '1' } }]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toBe('Ag==')
  const payload = state.calls.find(call => call[0] === 'prepare')[2]
  expect(payload.transaction.actions).toEqual([{ type: 'transfer', depositYocto: '1' }])
})

test('rejects a NEAR batch request that still carries Wallet Selector extras', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signAndSendTransactions',
        params: [
          {
            signerId: address,
            callbackUrl: undefined,
            transactions: [
              {
                receiverId: 'contract.testnet',
                actions: [
                  {
                    type: 'FunctionCall',
                    params: {
                      methodName: 'ping',
                      args: {},
                      gas: '1',
                      deposit: '0'
                    }
                  }
                ]
              }
            ]
          }
        ]
      },
      'https://x.rhea.finance',
      {}
    )
  ).rejects.toThrow(/invalid fields/)
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(false)
})

test('signs and broadcasts a Near Connect transaction after approval', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signAndSendTransaction',
        params: [
          {
            signerId: address,
            receiverId: 'contract.testnet',
            actions: [
              {
                enum: 'functionCall',
                functionCall: {
                  methodName: 'stake',
                  args: [123, 125],
                  gas: '300000000000000',
                  deposit: '0'
                }
              }
            ]
          }
        ]
      },
      'https://x.rhea.finance',
      {}
    )
  ).resolves.toEqual({ transaction: { hash: 'hash' }, status: { SuccessValue: '' } })
  expect(state.calls.filter(call => call[0] === 'broadcast')).toEqual([['broadcast', 'Ag==']])
  expect(state.calls.find(call => call[0] === 'prepare')[2].transaction.actions[0]).toMatchObject({
    args: 'e30=',
    gas: '300000000000000',
    depositYocto: '0'
  })
})

test('rejects a NEAR sign-and-send when native balance cannot cover the batch', async () => {
  const state = harness({ accountAmountRaw: '1' })
  await expect(
    state.handler.request(
      {
        method: 'signAndSendTransaction',
        params: [
          {
            receiverId: 'contract.testnet',
            actions: [
              {
                methodName: 'ft_transfer_call',
                args: { amount: '1' },
                gas: '600000000000000',
                deposit: '1'
              }
            ]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toBeInstanceOf(NativeTransferProviderError)
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('maps a NEAR broadcast RPC failure to a provider error with the RPC message', async () => {
  const state = harness({
    broadcastError: new NearRpcError('rpc-error', 'NEAR RPC request failed')
  })
  await expect(
    state.handler.request(
      {
        method: 'signAndSendTransaction',
        params: [
          {
            receiverId: 'recipient.testnet',
            actions: [{ type: 'Transfer', params: { deposit: '1' } }]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({
    name: 'NativeTransferProviderError',
    message: 'NEAR RPC request failed'
  })
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(true)
})

test('does not broadcast a signed NEAR transaction after site authorization is revoked', async () => {
  const state = harness()
  const confirm = state.signer.confirm
  state.signer.confirm = async (...args) => {
    const result = await confirm(...args)
    state.revoke()
    return result
  }
  await expect(
    state.handler.request(
      {
        method: 'signAndSendTransaction',
        params: [
          {
            receiverId: 'recipient.testnet',
            actions: [{ type: 'Transfer', params: { deposit: '1' } }]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toThrow('Site connection was revoked')
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('allocates consecutive nonces for a NEAR transaction batch', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'requestSignTransactions',
        params: [
          {
            transactions: [
              {
                receiverId: 'one.testnet',
                actions: [{ methodName: 'one', args: {}, gas: '1', deposit: '0' }]
              },
              {
                receiverId: 'two.testnet',
                actions: [{ methodName: 'two', args: {}, gas: '2', deposit: '0' }]
              }
            ]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toEqual({ txs: [{ signedTx: 'Ag==' }, { signedTx: 'Ag==' }] })
  expect(
    state.calls.filter(call => call[0] === 'prepare').map(call => call[2].transaction.nonce)
  ).toEqual(['8', '9'])
})

test('signs a NEP-413 message through the message approval path', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signMessage',
        params: [
          {
            message: 'hello',
            recipient: 'dapp.testnet',
            nonce: Array(32).fill(1),
            callbackUrl: null,
            state: 'state'
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toEqual({
    accountId: address,
    publicKey: 'ed25519:key',
    signature: 'AA==',
    state: 'state'
  })
  expect(state.calls.find(call => call[0] === 'approval')[1]).toBe('nearMessage')
})

test('cancels unsigned NEAR transactions on rejection or signing failure without broadcasting', async () => {
  const request = {
    method: 'signAndSendTransaction',
    params: [
      { receiverId: 'recipient.testnet', actions: [{ type: 'Transfer', params: { deposit: '1' } }] }
    ]
  }
  const rejected = harness({ approved: false })
  await expect(rejected.handler.request(request, 'https://dapp.example', {})).rejects.toMatchObject(
    { code: 4001 }
  )
  expect(rejected.calls.some(call => call[0] === 'confirm')).toBe(false)

  const failed = harness()
  failed.signer.confirm = async () => {
    throw new Error('private signing failure')
  }
  await expect(failed.handler.request(request, 'https://dapp.example', {})).rejects.toThrow(
    'private signing failure'
  )
  for (const state of [rejected, failed]) {
    expect(state.calls.some(call => call[0] === 'cancel')).toBe(true)
    expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
  }
})

test('main mode keeps every authorized NEAR account from the native handler', async () => {
  const state = harness({ nativeAccounts: [address, 'bob.testnet'] })
  await expect(
    state.handler.request({ method: 'getAccounts', params: [] }, 'https://dapp.example', {})
  ).resolves.toEqual([address, 'bob.testnet'])
  await expect(state.handler.getSessionAccounts('https://dapp.example')).resolves.toEqual([
    address,
    'bob.testnet'
  ])
})

test('private mode exposes the Incognito NEAR account and signs with the PEA key', async () => {
  const state = harness({
    executionIdentity: async () => ({
      mode: 'private',
      address: incognitoAddress,
      publicKey: incognitoPublicKey,
      signingKind: 'pea-near-transaction',
      revision: 1
    })
  })
  await expect(
    state.handler.request(
      {
        method: 'signTransaction',
        params: [
          {
            receiverId: 'contract.testnet',
            actions: [{ methodName: 'ping', args: { value: '1' }, gas: '1', deposit: '0' }]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toBe('Ag==')
  expect(state.calls.find(call => call[0] === 'prepare')[2]).toMatchObject({
    kind: 'pea-near-transaction',
    transaction: { signerId: incognitoAddress }
  })
  expect(state.calls.find(call => call[0] === 'accessKey')).toEqual([
    'accessKey',
    incognitoAddress,
    incognitoPublicKey
  ])
  expect(state.calls.find(call => call[0] === 'approval')[2]).toMatchObject({
    executionMode: 'private'
  })

  await expect(
    state.handler.request(
      {
        method: 'signMessage',
        params: [
          {
            message: 'hello',
            recipient: 'dapp.testnet',
            nonce: Array(32).fill(1),
            callbackUrl: null,
            state: 'state'
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toMatchObject({ accountId: incognitoAddress })
  expect(state.calls.filter(call => call[0] === 'prepare').at(-1)[2]).toMatchObject({
    kind: 'pea-near-message',
    request: { accountId: incognitoAddress }
  })
})

const delegateRequest = {
  method: 'signDelegateActions',
  params: [
    {
      signerId: address,
      delegateActions: [
        {
          receiverId: 'one.testnet',
          nonce: '10',
          maxBlockHeight: '2100',
          actions: [
            {
              type: 'FunctionCall',
              params: { methodName: 'one', args: { n: 1 }, gas: '1', deposit: '0' }
            }
          ]
        },
        {
          receiverId: 'two.testnet',
          nonce: '11',
          maxBlockHeight: '2100',
          actions: [{ enum: 'transfer', transfer: { deposit: '1' } }]
        }
      ]
    }
  ]
}

test('signs a NEAR delegate action batch in request order without broadcasting', async () => {
  const state = harness()
  await expect(state.handler.request(delegateRequest, 'https://dapp.example', {})).resolves.toEqual(
    {
      signedDelegateActions: ['signed-one.testnet', 'signed-two.testnet']
    }
  )
  expect(
    state.calls.filter(call => call[0] === 'prepare').map(call => call[2].delegateAction.nonce)
  ).toEqual(['10', '11'])
  expect(state.calls.filter(call => call[0] === 'approval')).toHaveLength(1)
  expect(state.calls.find(call => call[0] === 'approval')[1]).toBe('nearDelegateAction')
  expect(
    state.calls.find(call => call[0] === 'approval')[2].review.summary.fields.items
  ).toHaveLength(2)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('closes a kept inline prompt once after a NEAR delegate batch finishes', async () => {
  for (const failConfirm of [false, true]) {
    const calls = []
    const state = harness({
      failConfirm,
      finishInlinePrompt: () => {
        calls.push([
          'finishInlinePrompt',
          state.calls.filter(call => call[0] === 'confirm').length
        ])
      }
    })
    if (failConfirm) {
      await expect(
        state.handler.request(delegateRequest, 'https://dapp.example', {})
      ).rejects.toThrow('Ledger signing failed')
    } else {
      await expect(
        state.handler.request(delegateRequest, 'https://dapp.example', {})
      ).resolves.toEqual({
        signedDelegateActions: ['signed-one.testnet', 'signed-two.testnet']
      })
    }
    expect(calls).toEqual([['finishInlinePrompt', failConfirm ? 1 : 2]])
  }
})

test('rejects a NEAR delegate action batch without confirming or broadcasting', async () => {
  const state = harness({ approved: false })
  await expect(
    state.handler.request(delegateRequest, 'https://dapp.example', {})
  ).rejects.toMatchObject({
    code: 4001
  })
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect([
    ...new Set(state.calls.filter(call => call[0] === 'cancel').map(call => call[2]))
  ]).toHaveLength(2)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('does not confirm NEAR delegate actions after site authorization is revoked', async () => {
  const state = harness({
    onApproval: () => {
      state.revoke()
    }
  })
  await expect(state.handler.request(delegateRequest, 'https://dapp.example', {})).rejects.toThrow(
    'Site connection was revoked'
  )
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(true)
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(state.calls.some(call => call[0] === 'cancel')).toBe(true)
})

test('rejects illegal NEAR delegate nonces and expiry without preparing', async () => {
  const state = harness()
  await expect(
    state.handler.request(
      {
        method: 'signDelegateActions',
        params: [
          {
            delegateActions: [
              {
                receiverId: 'one.testnet',
                nonce: '7',
                maxBlockHeight: '2100',
                actions: [{ type: 'Transfer', params: { deposit: '1' } }]
              }
            ]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: -32602 })
  await expect(
    state.handler.request(
      {
        method: 'signDelegateActions',
        params: [
          {
            delegateActions: [
              {
                receiverId: 'one.testnet',
                nonce: '10',
                maxBlockHeight: '100',
                actions: [{ type: 'Transfer', params: { deposit: '1' } }]
              }
            ]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: -32602 })
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(false)
})

test('signs NEAR delegate actions for Ledger Full Access accounts and rejects PEA accounts', async () => {
  const hardware = harness()
  hardware.handler = new BackgroundNearDAppHandler({
    native: {
      async request() {
        return [address]
      },
      async notifyAccountsChanged() {},
      async getSessionAccounts() {
        return [address]
      }
    },
    network: { chainId, displayName: 'NEAR Testnet' },
    loadAuthorizedAccount: async () => ({
      context: {
        chainAccount: {
          id: 'chain-account:near:test',
          scope: { keyDomainId: 'key-domain:near:test', accountId: 'account:test', chainId },
          identity: { kind: 'account-identifier', value: address }
        },
        accountIndex: 0,
        publicKey,
        keyDomainSource: {
          kind: 'hardware',
          vendor: 'ledger',
          firmwareProfile: 'near',
          capabilities: ['near']
        }
      },
      reference: { walletId: 'key-domain:near:test', accountId: 'account:test' },
      address,
      publicKey,
      authorizationRevision: 1
    }),
    requestApproval: async () => ({ approved: true, requestId: 'approval:1' }),
    runActiveOperation: operation => operation(),
    signer: hardware.signer,
    rpc: {
      async assertExpectedChain() {},
      async getAccessKey() {
        return { nonce: '7', permission: { kind: 'full-access' } }
      },
      async getFinalBlock() {
        return { height: 100 }
      },
      async broadcastSignedTransactionAndWait() {
        throw new Error('broadcast')
      }
    }
  })
  await expect(
    hardware.handler.request(delegateRequest, 'https://dapp.example', {})
  ).resolves.toEqual({
    signedDelegateActions: ['signed-one.testnet', 'signed-two.testnet']
  })
  expect(
    await hardware.handler.request(
      { method: 'getDelegateActionSupport', params: [] },
      'https://dapp.example',
      {}
    )
  ).toBe(true)

  const pea = harness({
    executionIdentity: async () => ({
      mode: 'private',
      address: incognitoAddress,
      publicKey: incognitoPublicKey,
      signingKind: 'pea-near-transaction',
      revision: 1
    })
  })
  await expect(
    pea.handler.request(
      {
        method: 'signDelegateActions',
        params: [{ delegateActions: delegateRequest.params[0].delegateActions }]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({
    code: 4200
  })
  expect(pea.calls.some(call => call[0] === 'prepare')).toBe(false)
})

test('failed PEA derivation rejects without signing as the public NEAR account', async () => {
  const state = harness({
    executionIdentity: async () => {
      throw new Error('Incognito NEAR identity is unavailable')
    }
  })
  await expect(
    state.handler.request(
      {
        method: 'signTransaction',
        params: [
          {
            receiverId: 'contract.testnet',
            actions: [{ methodName: 'ping', args: { value: '1' }, gas: '1', deposit: '0' }]
          }
        ]
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toThrow('Incognito NEAR identity is unavailable')
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(false)
  expect(state.calls.some(call => call[0] === 'accessKey')).toBe(false)
})

const fundedBalance = '10000000000000000000000000'
const transferRequest = {
  method: 'signAndSendTransaction',
  params: [
    { signerId: address, receiverId: 'recipient.testnet', actions: [{ type: 'Transfer', params: { deposit: '1' } }] }
  ]
}
const batchRequest = (deposit = '0') => ({
  method: 'signAndSendTransactions',
  params: [
    {
      transactions: [
        { receiverId: 'one.testnet', actions: [{ methodName: 'one', args: {}, gas: '1', deposit }] },
        { receiverId: 'two.testnet', actions: [{ methodName: 'two', args: {}, gas: '2', deposit }] }
      ]
    }
  ]
})

test('opens a Station-marked NEAR review when only the fee is short', async () => {
  // Deposits are covered, the balance only lacks storage and prepaid gas.
  const state = harness({
    gasStationAvailable: true,
    accountAmountRaw: '1',
    accountAmounts: ['1', fundedBalance, fundedBalance]
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).resolves.toEqual(
    { transaction: { hash: 'hash' }, status: { SuccessValue: '' } }
  )
  const approval = state.calls.find(call => call[0] === 'approval')
  expect(approval[2]).toMatchObject({ stationPaysGas: true })
  expect(approval[2].nearFee).toMatchObject({
    depositsRaw: '1',
    transactionCount: 1
  })
  expect(approval[2].nearFee.requiredNativeRaw).toMatch(/^(0|[1-9]\d*)$/)
  expect(approval[2].selectable).toBeUndefined()
})

test('rejects a NEAR batch whose deposits exceed the balance even with the Station', async () => {
  const state = harness({ gasStationAvailable: true, accountAmountRaw: '0' })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).rejects.toMatchObject(
    { code: -32603 }
  )
  expect(state.calls.some(call => call[0] === 'approval')).toBe(false)
  expect(state.calls.some(call => call[0] === 'prepare')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('offers the payer choice once per batch and marks settled Station batches', async () => {
  const state = harness({ gasStationAvailable: true, fundingTaskStatus: 'completed' })
  await expect(
    state.handler.request(batchRequest(), 'https://dapp.example', {})
  ).resolves.toHaveLength(2)
  const approvals = state.calls.filter(call => call[0] === 'approval')
  expect(approvals).toHaveLength(2)
  expect(approvals[0][2].nearFee).toMatchObject({ transactionCount: 2 })
  expect(approvals[0][2].stationPaysGas).toBeUndefined()
  expect(approvals[0][2].selectable).toBeUndefined()
  expect(state.fundingTaskIntents).toEqual(['dapp:approval:1'])
  expect(approvals[1][2]).toMatchObject({
    selectable: false,
    stationPaysGas: true
  })
  expect(approvals[1][2].nearFee).toMatchObject({ transactionCount: 2 })
  expect(approvals[1][2].batchDeadlineAt).toBeLessThanOrEqual(Date.now() + 10 * 60_000)
  expect(approvals[1][2].batchDeadlineAt).toBeGreaterThan(Date.now())
  expect(state.calls.filter(call => call[0] === 'broadcast')).toHaveLength(2)
})

test('Gas Token batch follow-ups show the fee without Station window state', async () => {
  const state = harness({ gasStationAvailable: true, fundingTaskStatus: 'failed' })
  await expect(
    state.handler.request(batchRequest(), 'https://dapp.example', {})
  ).resolves.toHaveLength(2)
  const approvals = state.calls.filter(call => call[0] === 'approval')
  expect(approvals[1][2].selectable).toBe(false)
  expect(approvals[1][2].stationPaysGas).toBeUndefined()
  expect(approvals[1][2].batchDeadlineAt).toBeUndefined()
})

test('does not broadcast any batch transaction after a mid-batch rejection', async () => {
  const state = harness({ approvals: [{ approved: true }, { approved: false }] })
  await expect(state.handler.request(batchRequest(), 'https://dapp.example', {})).rejects.toMatchObject(
    { code: 4001 }
  )
  expect(state.calls.filter(call => call[0] === 'confirm')).toHaveLength(1)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('refuses to sign or broadcast when the access-key nonce moved', async () => {
  const atConfirm = harness({ accessKeyNonces: ['7', '9'] })
  await expect(
    atConfirm.handler.request(transferRequest, 'https://dapp.example', {})
  ).rejects.toMatchObject({ code: 4100 })
  expect(atConfirm.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(atConfirm.calls.some(call => call[0] === 'broadcast')).toBe(false)
  expect(atConfirm.calls.some(call => call[0] === 'cancel')).toBe(true)

  const atBroadcast = harness({ accessKeyNonces: ['7', '7', '7', '9'] })
  await expect(
    atBroadcast.handler.request(transferRequest, 'https://dapp.example', {})
  ).rejects.toMatchObject({ code: 4100 })
  expect(atBroadcast.calls.some(call => call[0] === 'confirm')).toBe(true)
  expect(atBroadcast.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('refuses to sign when the balance is still short after Station funding', async () => {
  const state = harness({ gasStationAvailable: true, accountAmountRaw: '1' })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).rejects.toMatchObject({
    code: -32603
  })
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
  expect(state.calls.some(call => call[0] === 'cancel')).toBe(true)
})

test('does not sign after the account changes while the approval is open', async () => {
  const state = harness({
    onApproval: () => {
      state.revoke()
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).rejects.toThrow(
    'Site connection was revoked'
  )
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('a review refresh re-bases the batch nonce and only signs the replacement', async () => {
  let refreshed = null
  const state = harness({
    gasStationAvailable: true,
    accessKeyNonces: ['7', '20', '20', '20', '20'],
    onApproval: async () => {
      const options = state.calls.find(call => call[0] === 'approval')[3]
      refreshed = await options.onReviewRefresh()
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).resolves.toMatchObject(
    { transaction: { hash: 'hash' } }
  )
  const prepared = state.calls.filter(call => call[0] === 'prepare')
  expect(prepared.map(call => call[2].transaction.nonce)).toEqual(['8', '21'])
  expect(state.calls.filter(call => call[0] === 'cancel').map(call => call[2])).toEqual([
    prepared[0][3]
  ])
  expect(state.calls.find(call => call[0] === 'confirm')[2]).toBe(prepared[1][3])
  expect(refreshed.review.expiresAt).toBeGreaterThan(Date.now())
  expect(refreshed.nearFee).toMatchObject({ transactionCount: 1 })
})

test('a refresh after the first signature keeps nonces and rejects a moved chain nonce', async () => {
  let seenApprovals = 0
  const kept = harness({
    approvals: [{ approved: true }, { approved: true }],
    accessKeyNonces: ['7', '7', '7', '7'],
    onApproval: async () => {
      seenApprovals += 1
      if (seenApprovals === 2) {
        const options = stateKept.calls.filter(call => call[0] === 'approval').at(-1)[3]
        await options.onReviewRefresh()
      }
    }
  })
  const stateKept = kept
  await expect(kept.handler.request(batchRequest(), 'https://dapp.example', {})).resolves.toHaveLength(2)
  expect(
    kept.calls.filter(call => call[0] === 'prepare').map(call => call[2].transaction.nonce)
  ).toEqual(['8', '9', '9'])
  expect(kept.calls.filter(call => call[0] === 'broadcast')).toHaveLength(2)

  let refreshError = null
  let approvalsSeen = 0
  const moved = harness({
    approvals: [{ approved: true }, { approved: false }],
    accessKeyNonces: ['7', '7', '7', '9'],
    onApproval: async () => {
      approvalsSeen += 1
      if (approvalsSeen === 2) {
        const options = moved.calls.filter(call => call[0] === 'approval').at(-1)[3]
        try {
          await options.onReviewRefresh()
        } catch (error) {
          refreshError = error
        }
      }
    }
  })
  await expect(moved.handler.request(batchRequest(), 'https://dapp.example', {})).rejects.toMatchObject({
    code: 4001
  })
  expect(refreshError).toMatchObject({ code: 4100 })
  expect(moved.calls.filter(call => call[0] === 'confirm')).toHaveLength(1)
  expect(moved.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('approvals wait outside the account lock and re-acquire it to sign', async () => {
  let chain = Promise.resolve()
  const runActiveOperation = operation => {
    const run = chain.then(operation)
    chain = run.then(
      () => {},
      () => {}
    )
    return run
  }
  let concurrentOutcome = null
  const state = harness({
    lock: runActiveOperation,
    onApproval: async () => {
      // Deadlocks if the survey still holds the account lock while the window is open.
      concurrentOutcome = await Promise.race([
        runActiveOperation(async () => 'account-switched').then(() => 'switched'),
        new Promise(resolve => setTimeout(() => resolve('stuck'), 200))
      ])
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).resolves.toMatchObject(
    { transaction: { hash: 'hash' } }
  )
  expect(concurrentOutcome).toBe('switched')
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(true)
})

test('NEAR Station approval windows share one batch clock', async () => {
  const { longApprovalTimeoutMs, EXTENDED_APPROVAL_TIMEOUT_MS, PendingRequestsManager } = await import(
    '../../../src/background/surface/pending-requests.ts'
  )
  expect(longApprovalTimeoutMs('evmTransaction', { stationPaysGas: true })).toBe(
    EXTENDED_APPROVAL_TIMEOUT_MS
  )
  expect(longApprovalTimeoutMs('nearTransaction', { stationPaysGas: false })).toBeUndefined()
  expect(longApprovalTimeoutMs('nearTransaction', { stationPaysGas: true })).toBe(
    EXTENDED_APPROVAL_TIMEOUT_MS
  )
  const remaining = 60_000
  const bounded = longApprovalTimeoutMs('nearTransaction', {
    stationPaysGas: true,
    batchDeadlineAt: Date.now() + remaining
  })
  expect(bounded).toBeGreaterThan(remaining - 2_000)
  expect(bounded).toBeLessThanOrEqual(remaining)

  const manager = new PendingRequestsManager()
  const batchDeadlineAt = Date.now() + remaining
  const stationId = manager.create(
    'https://dapp.example',
    'nearTransaction',
    { stationPaysGas: true, batchDeadlineAt },
    'wallet',
    'account',
    'mainnet',
    0
  )
  const stationDeadline = manager.extend(stationId)
  const gasTokenWindow = manager.create(
    'https://dapp.example',
    'nearTransaction',
    {},
    'wallet',
    'account',
    'mainnet',
    0
  )
  const gasTokenEntry = manager.get(gasTokenWindow)
  const gasTokenDeadline = manager.extend(gasTokenWindow)
  manager.cancel(stationId)
  manager.cancel(gasTokenWindow)
  expect(stationDeadline).toBeLessThanOrEqual(batchDeadlineAt)
  // Without the batch clock, an extension still lands on the fixed ten-minute deadline.
  expect(gasTokenDeadline).toBe(gasTokenEntry.timestamp + EXTENDED_APPROVAL_TIMEOUT_MS)
})

test('sign-and-send reviews show the batch fee even without the Station', async () => {
  const state = harness({ gasStationAvailable: false })
  await expect(
    state.handler.request(batchRequest(), 'https://dapp.example', {})
  ).resolves.toHaveLength(2)
  const approvals = state.calls.filter(call => call[0] === 'approval')
  expect(approvals[0][2].nearFee).toMatchObject({ transactionCount: 2 })
  expect(approvals[0][2].stationPaysGas).toBeUndefined()
  expect(approvals[0][2].selectable).toBeUndefined()
  expect(approvals[1][2].nearFee).toMatchObject({ transactionCount: 2 })
  expect(approvals[1][2]).toMatchObject({ selectable: false })
  expect(approvals[1][2].stationPaysGas).toBeUndefined()
  expect(state.calls.filter(call => call[0] === 'broadcast')).toHaveLength(2)
})


test('a failed review refresh discards the unseen replacement before signing', async () => {
  let refreshError = null
  const state = harness({
    // The refresh prepares its replacement, then authorization fails on re-validation.
    authorizationReadFailures: [false, false, false, true],
    onApproval: async () => {
      const options = state.calls.find(call => call[0] === 'approval')[3]
      try {
        await options.onReviewRefresh()
      } catch (error) {
        refreshError = error
      }
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).resolves.toMatchObject(
    { transaction: { hash: 'hash' } }
  )
  expect(refreshError).toMatchObject({ message: 'Site connection was revoked' })
  const prepared = state.calls.filter(call => call[0] === 'prepare')
  expect(prepared).toHaveLength(2)
  // The page never showed the replacement, so it is cancelled and never signed.
  expect(state.calls.filter(call => call[0] === 'cancel').map(call => call[2])).toContain(
    prepared[1][3]
  )
  expect(state.calls.find(call => call[0] === 'confirm')[2]).toBe(prepared[0][3])
})

test('a failed batch refresh leaves the reviewed nonce state untouched', async () => {
  let refreshError = null
  const state = harness({
    // The chain nonce moved and the refreshed fee read fails; nothing may commit.
    accessKeyNonces: ['7', '20', '20', '20'],
    costConfigErrors: [false, true],
    onApproval: async () => {
      const options = state.calls.find(call => call[0] === 'approval')[3]
      try {
        await options.onReviewRefresh()
      } catch (error) {
        refreshError = error
      }
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).rejects.toMatchObject(
    { code: 4100 }
  )
  expect(refreshError).toBeTruthy()
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})

test('a replacement command that fails to prepare never commits the staged refresh', async () => {
  let refreshError = null
  const state = harness({
    // The staged nonce is 20, but the Worker cannot prepare the replacement command;
    // the still-displayed review keeps the original nonce state, so the moved chain
    // nonce fails the confirm re-check instead of signing a stale command.
    accessKeyNonces: ['7', '20', '20', '20'],
    prepareErrors: [false, new Error('NEAR signing worker unavailable')],
    onApproval: async () => {
      const options = state.calls.find(call => call[0] === 'approval')[3]
      try {
        await options.onReviewRefresh()
      } catch (error) {
        refreshError = error
      }
    }
  })
  await expect(state.handler.request(transferRequest, 'https://dapp.example', {})).rejects.toMatchObject(
    { code: 4100 }
  )
  expect(refreshError).toMatchObject({ message: 'NEAR signing worker unavailable' })
  // Only the original command was ever prepared, and nothing was signed or sent.
  expect(state.calls.filter(call => call[0] === 'prepare')).toHaveLength(1)
  expect(state.calls.some(call => call[0] === 'confirm')).toBe(false)
  expect(state.calls.some(call => call[0] === 'broadcast')).toBe(false)
})
