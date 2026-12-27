import { test } from 'node:test'
import { expect } from '@playwright/test'

import { BackgroundEvmTransferController } from '../../../../src/background/chains/evm/evm-transfer-controller.ts'

const chainAccount = Object.freeze({
  id: 'chain-account:evm:active',
  scope: {
    keyDomainId: 'key-domain:active',
    accountId: 'account:active',
    chainId: 'eip155:1'
  },
  derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
  identity: {
    kind: 'account-identifier',
    value: '0x1111111111111111111111111111111111111111'
  },
  createdAt: 1
})

const activeContext = Object.freeze({
  generationId: 'metadata:generation:active',
  chainAccount,
  keyDomainSource: { kind: 'software', mnemonicWordCount: 24 }
})
const privateExecutionAccount = Object.freeze({
  kind: 'pea',
  address: '0x3333333333333333333333333333333333333333',
  addressIndex: 0
})

const hardwareContext = Object.freeze({
  generationId: 'metadata:generation:hardware',
  chainAccount,
  keyDomainSource: Object.freeze({
    kind: 'hardware',
    vendor: 'keystone',
    firmwareProfile: 'multi-coin',
    capabilities: Object.freeze(['bitcoin', 'evm'])
  })
})

function setup(active = activeContext, validateRheaSwapQuote) {
  const calls = []
  const signing = Object.freeze({
    commandId: 'signing-command:internal',
    chainId: 'eip155:1',
    operation: 'transaction',
    summary: { schema: 'evm.transaction.v1' },
    payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
    execution: { kind: 'internal' },
    expiresAt: 5_000
  })
  const results = {
    prepare: Object.freeze({ graph: { root: { id: 'transaction:prepared' } }, signing }),
    pending: Object.freeze({ graph: { root: { id: 'transaction:pending' } }, signing }),
    approve: Object.freeze({
      status: 'broadcast',
      graph: { root: { id: 'transaction:approved' } }
    }),
    reject: Object.freeze({ root: { id: 'transaction:rejected' } }),
    resume: Object.freeze({
      status: 'signed-pending-broadcast',
      graph: { root: { id: 'transaction:resumed' } }
    })
  }
  const orchestrator = {
    estimateFee: async input => {
      calls.push(['estimate', input])
      return {
        chainId: 'eip155:1',
        maximumFeeWei: '63000',
        gasLimit: '21000',
        maxFeePerGasWei: '3',
        maxPriorityFeePerGasWei: '1'
      }
    },
    prepare: async input => {
      calls.push(['prepare', input])
      return results.prepare
    },
    approve: async input => {
      calls.push(['approve', input])
      return results.approve
    },
    getPendingApproval: async input => {
      calls.push(['get-pending', input])
      return results.pending
    },
    reject: async input => {
      calls.push(['reject', input])
      return results.reject
    },
    resumeBroadcast: async input => {
      calls.push(['resume', input])
      return results.resume
    }
  }
  return {
    calls,
    results,
    controller: new BackgroundEvmTransferController({
      orchestrator,
      validateRheaSwapQuote,
      loadActiveContext: async () => active,
      resolveExternalSigner: async () => {
        throw new Error('unexpected hardware signer resolution')
      },
      resolvePrivateExecutionAccount: async context => {
        calls.push(['resolve-private', context])
        return privateExecutionAccount
      },
      readTokenAllowance: async (token, owner, spender) => {
        calls.push(['allowance', token, owner, spender])
        return '2000000'
      }
    })
  }
}

test.describe('Background EVM transfer controller', () => {
  test('estimates only for the active chain and selected execution account without preparing a review', async () => {
    const { calls, controller } = setup()
    const intent = {
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '1'
    }
    await expect(controller.estimateTransferFee(intent, 'fast', 'private')).resolves.toMatchObject({
      maximumFeeWei: '63000'
    })
    expect(calls).toEqual([
      ['resolve-private', activeContext],
      [
        'estimate',
        {
          chainAccount,
          intent,
          executionAccount: privateExecutionAccount,
          feeSelection: { kind: 'tier', tier: 'fast' }
        }
      ]
    ])
    await expect(
      controller.estimateTransferFee({ ...intent, assetId: 'eip155:8453/slip44:60' })
    ).rejects.toThrow(/active network/)
    await expect(
      controller.estimateContractCallFee({
        chainId: 'eip155:8453',
        contractAddress: intent.recipient,
        valueRaw: '0',
        calldata: '0x1234'
      })
    ).rejects.toThrow(/active network/)
    expect(calls).toHaveLength(2)
  })
  test('reads allowance only for the selected active execution account', async () => {
    const { calls, controller } = setup()
    const token = '0x2222222222222222222222222222222222222222'
    const spender = '0x4444444444444444444444444444444444444444'

    await expect(
      controller.getTokenAllowance(token, spender, chainAccount.identity.value, 'main')
    ).resolves.toBe('2000000')
    await expect(
      controller.getTokenAllowance(token, spender, privateExecutionAccount.address, 'private')
    ).resolves.toBe('2000000')
    await expect(
      controller.getTokenAllowance(token, spender, chainAccount.identity.value, 'private')
    ).rejects.toThrow(/does not match/)
    expect(calls).toEqual([
      ['allowance', token, chainAccount.identity.value, spender],
      ['resolve-private', activeContext],
      ['allowance', token, privateExecutionAccount.address, spender],
      ['resolve-private', activeContext]
    ])
  })

  test('parses an exact transfer intent and binds it to the active Storage V2 account', async () => {
    const { calls, controller, results } = setup()
    const intent = {
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '123'
    }

    const nearIntentsBinding = {
      schemaVersion: 1,
      provider: 'near-intents',
      kind: 'swap',
      depositAddress: intent.recipient,
      refundAddress: chainAccount.identity.value,
      expiresAt: Date.now() + 60_000,
      origin: {
        chainId: 'eip155:1',
        assetId: intent.assetId,
        protocolAssetId: 'nep141:eth.omft.near'
      },
      destination: {
        chainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
        assetId: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133',
        protocolAssetId: 'nep141:zec.omft.near',
        recipient: 'u1destination',
        expectedAmountRaw: '100',
        minimumAmountRaw: '99'
      }
    }

    await expect(
      controller.prepare(intent, {
        ...nearIntentsBinding,
        refundAddress: privateExecutionAccount.address
      })
    ).rejects.toThrow(/refund/)
    await expect(
      controller.prepare(intent, { ...nearIntentsBinding, expiresAt: 1 })
    ).rejects.toThrow(/binding/)
    await expect(
      controller.prepare(intent, nearIntentsBinding, 'low', 'main', undefined, {})
    ).rejects.toThrow(/multiple/)
    const review = await controller.prepare(intent, nearIntentsBinding, 'low')
    expect(review).toEqual({
      graph: results.prepare.graph,
      review: {
        chainId: results.prepare.signing.chainId,
        operation: 'transaction',
        summary: results.prepare.signing.summary,
        payloadFingerprint: results.prepare.signing.payloadFingerprint,
        expiresAt: results.prepare.signing.expiresAt
      }
    })
    expect(review.review).not.toHaveProperty('commandId')
    expect(review.review).not.toHaveProperty('execution')
    expect(calls).toEqual([
      [
        'prepare',
        {
          chainAccount,
          intent,
          nearIntentsBinding,
          feeSelection: { kind: 'tier', tier: 'low' },
          signingMode: 'internal'
        }
      ]
    ])
    await expect(controller.prepare({ ...intent, data: '0x' })).rejects.toThrow(/invalid fields/i)
    expect(calls).toHaveLength(1)
  })

  test('derives and binds the selected Private Execution Address inside Background', async () => {
    const { calls, controller } = setup()
    const intent = {
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '123'
    }

    await controller.prepare(intent, undefined, 'fast', 'private')

    expect(calls).toEqual([
      ['resolve-private', activeContext],
      [
        'prepare',
        {
          chainAccount,
          intent,
          executionAccount: privateExecutionAccount,
          feeSelection: { kind: 'tier', tier: 'fast' },
          signingMode: 'internal'
        }
      ]
    ])
    await expect(controller.prepare(intent, undefined, undefined, 'forged')).rejects.toThrow(
      /execution mode/i
    )
  })

  test('rejects a cross-network asset before transaction preparation', async () => {
    const { calls, controller } = setup()
    await expect(
      controller.prepare({
        assetId: 'eip155:8453/slip44:60',
        recipient: '0x2222222222222222222222222222222222222222',
        amountRaw: '1'
      })
    ).rejects.toThrow(/active network/i)
    expect(calls).toEqual([])
  })

  test('parses and binds a contract call to the active EVM network', async () => {
    const { calls, controller } = setup()
    const intent = {
      chainId: 'eip155:1',
      contractAddress: '0x2222222222222222222222222222222222222222',
      valueRaw: '0',
      calldata: '0x12345678'
    }

    await expect(controller.prepareContractCall(intent)).resolves.toMatchObject({
      graph: { root: { id: 'transaction:prepared' } },
      review: { chainId: 'eip155:1' }
    })
    expect(calls).toEqual([
      [
        'prepare',
        {
          chainAccount,
          intent,
          feeSelection: { kind: 'tier', tier: 'standard' },
          signingMode: 'internal'
        }
      ]
    ])
    await controller.prepareContractCall(intent, 'fast')
    expect(calls.at(-1)).toEqual([
      'prepare',
      {
        chainAccount,
        intent,
        feeSelection: { kind: 'tier', tier: 'fast' },
        signingMode: 'internal'
      }
    ])
    await controller.prepareContractCall(intent, 'low', undefined, undefined, 'private')
    expect(calls.slice(-2)).toEqual([
      ['resolve-private', activeContext],
      [
        'prepare',
        {
          chainAccount,
          intent,
          feeSelection: { kind: 'tier', tier: 'low' },
          executionAccount: privateExecutionAccount,
          signingMode: 'internal'
        }
      ]
    ])
    await expect(
      controller.prepareContractCall({ ...intent, chainId: 'eip155:8453' })
    ).rejects.toThrow(/active network/i)
    expect(calls).toHaveLength(4)
  })

  test('binds a Keystone transfer to the exact active hardware signing context', async () => {
    const calls = []
    const externalSigner = Object.freeze({
      vendor: 'keystone',
      derivationPath: "m/44'/60'/0'/0/0",
      masterFingerprintHex: 'e9181cf3',
      address: chainAccount.identity.value.toLowerCase()
    })
    const signing = Object.freeze({
      commandId: 'signing-command:keystone',
      chainId: 'eip155:1',
      operation: 'transaction',
      summary: { schema: 'evm.transaction.v1' },
      payloadFingerprint: { algorithm: 'sha256', digestHex: 'a'.repeat(64) },
      execution: { kind: 'external' },
      expiresAt: 5_000
    })
    const controller = new BackgroundEvmTransferController({
      orchestrator: {
        prepare: async input => {
          calls.push(['prepare', input])
          return { graph: { root: { id: 'transaction:prepared' } }, signing }
        }
      },
      loadActiveContext: async () => hardwareContext,
      resolveExternalSigner: async value => {
        calls.push(['resolve', value])
        return externalSigner
      },
      readTokenAllowance: async () => {
        throw new Error('unexpected allowance read')
      }
    })
    const intent = {
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '123'
    }

    await expect(controller.prepare(intent)).resolves.toMatchObject({
      review: { chainId: 'eip155:1', payloadFingerprint: signing.payloadFingerprint }
    })
    expect(calls).toEqual([
      ['resolve', chainAccount],
      [
        'prepare',
        {
          chainAccount,
          intent,
          signingMode: 'external',
          externalSigner: {
            address: externalSigner.address,
            bindingId: expect.stringMatching(/^0x[0-9a-f]{64}$/)
          }
        }
      ]
    ])
    await expect(controller.prepare(intent, undefined, undefined, 'private')).rejects.toThrow(
      /signer does not match/
    )
    await expect(
      controller.prepare(intent, undefined, undefined, 'main', privateExecutionAccount)
    ).rejects.toThrow(/signer does not match/)
  })

  test('resolves the active scope for review, approval, rejection, and raw transaction recovery', async () => {
    const { calls, controller, results } = setup()
    const fingerprint = 'a'.repeat(64)

    await expect(controller.getPendingApproval('transaction:evm:0')).resolves.toMatchObject({
      graph: results.pending.graph,
      review: { payloadFingerprint: results.pending.signing.payloadFingerprint }
    })
    await expect(controller.approve('transaction:evm:1', fingerprint)).resolves.toBe(
      results.approve
    )
    const authorizedContexts = []
    await expect(
      controller.approveForDApp('transaction:evm:dapp', fingerprint, async context => {
        authorizedContexts.push(context)
      })
    ).resolves.toBe(results.approve)
    expect(authorizedContexts).toEqual([activeContext])
    await expect(controller.reject('transaction:evm:2')).resolves.toBe(results.reject)
    await expect(
      controller.rejectForScope('transaction:evm:scoped', {
        keyDomainId: chainAccount.scope.keyDomainId,
        accountId: chainAccount.scope.accountId
      })
    ).resolves.toBe(results.reject)
    await expect(controller.resumeBroadcast('transaction:evm:3')).resolves.toBe(results.resume)
    expect(calls).toEqual([
      ['get-pending', { scope: chainAccount.scope, transactionId: 'transaction:evm:0' }],
      ['get-pending', { scope: chainAccount.scope, transactionId: 'transaction:evm:1' }],
      [
        'approve',
        {
          scope: chainAccount.scope,
          transactionId: 'transaction:evm:1',
          payloadFingerprint: fingerprint
        }
      ],
      ['get-pending', { scope: chainAccount.scope, transactionId: 'transaction:evm:dapp' }],
      [
        'approve',
        {
          scope: chainAccount.scope,
          transactionId: 'transaction:evm:dapp',
          authorize: expect.any(Function),
          payloadFingerprint: fingerprint
        }
      ],
      ['reject', { scope: chainAccount.scope, transactionId: 'transaction:evm:2' }],
      [
        'reject',
        {
          scope: {
            keyDomainId: chainAccount.scope.keyDomainId,
            accountId: chainAccount.scope.accountId
          },
          transactionId: 'transaction:evm:scoped'
        }
      ],
      ['resume', { scope: chainAccount.scope, transactionId: 'transaction:evm:3' }]
    ])
  })

  test('binds a Private contract call to the prepared quote, including value and calldata', async t => {
    const { RheaSwapSessionCoordinator } =
      await import('../../../../src/background/swap/rhea/rhea-swap-session-coordinator.ts')
    for (const key of ['__RHEA_SEND_ACCESS_TOKEN__', '__RHEA_SWAP_ACCESS_TOKEN__']) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value: 'offline' })
      t.after(() =>
        previous
          ? Object.defineProperty(globalThis, key, previous)
          : Reflect.deleteProperty(globalThis, key)
      )
    }
    const { controller, calls } = setup(activeContext, async (_, mode, binding) => {
      expect(mode).toBe('private')
      return binding
    })
    const chainId = chainAccount.scope.chainId
    const origin = {
      chainId,
      assetId: `${chainId}/slip44:60`,
      protocolChainId: '1',
      protocolAssetId: 'nep141:eth.omft.near'
    }
    const sender = privateExecutionAccount.address
    const receivedAt = Date.now()
    const expiresAt = receivedAt + 60_000
    const target = `0x${'4'.repeat(40)}`
    const binding = {
      schemaVersion: 1,
      provider: 'rhea-cross-chain-dex',
      kind: 'swap',
      quoteHandle: 'rhea-quote:contract',
      executionId: 'reviewed',
      router: 'swap',
      sender,
      sourceTarget: target,
      originAmountRaw: '123',
      expiresAt,
      isCrossChain: false,
      origin,
      destination: {
        ...origin,
        recipient: sender,
        expectedAmountRaw: '100',
        minimumAmountRaw: '99'
      }
    }
    const service = RheaSwapSessionCoordinator.prototype
    t.mock.method(service, 'readQuoteSecurityContext', async () => ({
      scope: {
        walletId: chainAccount.scope.keyDomainId,
        accountId: chainAccount.scope.accountId,
        purpose: 'private-swap'
      },
      request: {
        fromChain: '1',
        sender,
        recipient: sender,
        tokenIn: { address: `0x${'0'.repeat(40)}` }
      }
    }))
    t.mock.method(service, 'readQuoteView', async () => ({ receivedAt, expiresAt }))
    t.mock.method(service, 'readPreparedBuild', async () => ({
      fromChain: '1',
      toChain: '1',
      executionId: 'reviewed',
      router: 'swap',
      amountIn: '123',
      estimatedOut: '100',
      minAmountOut: '99',
      isCrossChain: false,
      execution: {
        kind: 'evm-transaction',
        tx: { chainId: 1, to: target, value: '123', data: '0x12345678' }
      }
    }))
    const call = { chainId, contractAddress: target, valueRaw: '123', calldata: '0x12345678' }
    const prepare = change =>
      controller.prepareContractCall(
        { ...call, ...change },
        undefined,
        binding,
        undefined,
        'private'
      )
    await expect(prepare({ calldata: '0x12345679' })).rejects.toThrow(/reviewed quote/)
    await expect(prepare({ valueRaw: '124' })).rejects.toThrow(/reviewed quote/)
    await prepare({})
    expect(calls.filter(([kind]) => kind === 'prepare')).toEqual([
      [
        'prepare',
        expect.objectContaining({
          intent: call,
          rheaSwapBinding: binding,
          executionAccount: privateExecutionAccount
        })
      ]
    ])
  })

  test('binds a native empty-calldata transfer to the prepared quote', async t => {
    const { RheaSwapSessionCoordinator } =
      await import('../../../../src/background/swap/rhea/rhea-swap-session-coordinator.ts')
    for (const key of ['__RHEA_SEND_ACCESS_TOKEN__', '__RHEA_SWAP_ACCESS_TOKEN__']) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { configurable: true, value: 'offline' })
      t.after(() =>
        previous
          ? Object.defineProperty(globalThis, key, previous)
          : Reflect.deleteProperty(globalThis, key)
      )
    }
    const { controller, calls } = setup(activeContext, async (_, mode, binding) => {
      expect(mode).toBe('main')
      return binding
    })
    const chainId = chainAccount.scope.chainId
    const origin = {
      chainId,
      assetId: `${chainId}/slip44:60`,
      protocolChainId: '1',
      protocolAssetId: 'nep141:eth.omft.near'
    }
    const sender = chainAccount.identity.value
    const receivedAt = Date.now()
    const expiresAt = receivedAt + 60_000
    const target = `0x${'4'.repeat(40)}`
    const binding = {
      schemaVersion: 1,
      provider: 'rhea-cross-chain-dex',
      kind: 'swap',
      quoteHandle: 'rhea-quote:native-transfer',
      executionId: 'reviewed',
      router: 'swap',
      sender,
      sourceTarget: target,
      originAmountRaw: '123',
      expiresAt,
      isCrossChain: true,
      origin,
      destination: {
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        protocolChainId: 'near',
        protocolAssetId: 'nep141:wrap.near',
        recipient: sender,
        expectedAmountRaw: '100',
        minimumAmountRaw: '99'
      }
    }
    const service = RheaSwapSessionCoordinator.prototype
    t.mock.method(service, 'readQuoteSecurityContext', async () => ({
      scope: {
        walletId: chainAccount.scope.keyDomainId,
        accountId: chainAccount.scope.accountId,
        purpose: 'wallet-swap'
      },
      request: {
        fromChain: '1',
        sender,
        recipient: sender,
        tokenIn: { address: `0x${'0'.repeat(40)}` }
      }
    }))
    t.mock.method(service, 'readQuoteView', async () => ({ receivedAt, expiresAt }))
    let buildData = '0x'
    t.mock.method(service, 'readPreparedBuild', async () => ({
      fromChain: '1',
      toChain: 'near',
      executionId: 'reviewed',
      router: 'swap',
      amountIn: '123',
      estimatedOut: '100',
      minAmountOut: '99',
      isCrossChain: true,
      execution: {
        kind: 'evm-transaction',
        tx: { chainId: 1, to: target, value: '123', data: buildData }
      }
    }))
    const intent = { assetId: origin.assetId, recipient: target, amountRaw: '123' }
    const prepare = (change = {}) =>
      controller.prepare({ ...intent, ...change }, undefined, undefined, 'main', undefined, binding)
    await expect(prepare({ amountRaw: '124' })).rejects.toThrow(/reviewed/)
    await expect(prepare({ recipient: `0x${'5'.repeat(40)}` })).rejects.toThrow(/reviewed/)
    buildData = '0x12345678'
    await expect(prepare()).rejects.toThrow(/reviewed quote/)
    buildData = '0x'
    await prepare()
    expect(calls.filter(([kind]) => kind === 'prepare')).toEqual([
      [
        'prepare',
        expect.objectContaining({
          intent,
          rheaSwapBinding: binding
        })
      ]
    ])
  })

  test('checks a persisted RHEA quote before approving an already prepared EVM transaction', async () => {
    const binding = {
      provider: 'rhea-cross-chain-dex',
      quoteHandle: 'rhea-quote:legacy',
      sender: privateExecutionAccount.address,
      destination: { recipient: chainAccount.identity.value }
    }
    let approved = false
    const options = {
      orchestrator: {
        getPendingApproval: async () => ({ graph: { root: { intent: { protocol: binding } } } }),
        approve: async () => {
          approved = true
          return { status: 'broadcast' }
        }
      },
      loadActiveContext: async () => activeContext,
      resolveExternalSigner: async () => {
        throw new Error('unexpected signer')
      },
      readTokenAllowance: async () => '0'
    }
    const unverified = new BackgroundEvmTransferController(options)
    await expect(unverified.approve('transaction:evm:legacy', 'a'.repeat(64))).rejects.toThrow(
      /authorization/
    )
    const controller = new BackgroundEvmTransferController({
      ...options,
      validateRheaSwapQuote: async quoteHandle => {
        expect(quoteHandle).toBe(binding.quoteHandle)
        throw new Error('Private quote needs to be refreshed before signing.')
      }
    })
    await expect(controller.approve('transaction:evm:legacy', 'a'.repeat(64))).rejects.toThrow(
      /refreshed/
    )
    expect(approved).toBe(false)
  })

  test('fails closed when the active Account has no EVM ChainAccount', async () => {
    const { controller } = setup(null)
    await expect(
      controller.prepare({
        assetId: 'eip155:1/slip44:60',
        recipient: '0x2222222222222222222222222222222222222222',
        amountRaw: '1'
      })
    ).rejects.toThrow(/no EVM ChainAccount/i)
  })
})
