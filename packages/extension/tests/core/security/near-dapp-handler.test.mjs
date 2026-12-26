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
  executionIdentity,
  nativeAccounts,
  onApproval,
  accountAmountRaw = '1000000000000000000000000000000',
  accountMissing = false,
  broadcastError,
  finishInlinePrompt,
  failConfirm = false
} = {}) {
  const calls = []
  let authorized = true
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
      calls.push(['prepare', keyDomainId, payload])
      const message = payload.kind === 'near-nep413-message' || payload.kind === 'pea-near-message'
      const delegate = payload.kind === 'near-delegate-action'
      const signerId = message
        ? payload.request.accountId
        : delegate
          ? payload.delegateAction.signerId
          : payload.transaction.signerId
      const commandId = `signing-command:near:${message ? 'message' : delegate ? 'delegate' : 'transaction'}:${calls.length}`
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
      if (!authorized) throw new Error('Site connection was revoked')
      return { ...active, authorizationRevision: 1 }
    },
    ...(executionIdentity === undefined ? {} : { resolveExecutionIdentity: executionIdentity }),
    requestApproval: async (_origin, action, data) => {
      calls.push(['approval', action, data])
      if (onApproval) await onApproval()
      return {
        approved,
        requestId: 'approval:1',
        ...(finishInlinePrompt === undefined ? {} : { finishInlinePrompt })
      }
    },
    runActiveOperation: operation => operation(),
    signer,
    rpc: {
      async assertExpectedChain() {
        calls.push(['attest'])
      },
      async getAccessKey() {
        calls.push(['accessKey', ...arguments])
        return {
          nonce: '7',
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
          amountRaw: accountAmountRaw,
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
        return nearCostConfig()
      },
      async broadcastSignedTransactionAndWait(transaction) {
        calls.push(['broadcast', transaction])
        if (broadcastError) throw broadcastError
        return { transaction: { hash: 'hash' }, status: { SuccessValue: '' } }
      }
    }
  })
  return { handler, calls, signer, revoke: () => (authorized = false) }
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
