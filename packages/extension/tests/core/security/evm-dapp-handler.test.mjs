import { test } from 'node:test'
import { expect } from '@playwright/test'

import { isRequestingPageOpen } from '../../../src/background/dapp-document.ts'
import { BackgroundEvmDAppHandler } from '../../../src/background/evm-dapp-handler.ts'
import { DAppManager } from '../../../src/core/dapp/dapp-manager.ts'
import { dappSiteKey } from '../../../src/core/dapp/site-scope.ts'
import { BUILTIN_EVM_NETWORKS, EVM_NETWORKS } from '../../../src/config/networks.ts'
import { EvmRpcError } from '../../../src/infrastructure/chains/evm/evm-rpc-client.ts'
import { EvmTransactionError } from '../../../src/infrastructure/chains/evm/evm-transaction-builder.ts'

const account = {
  generationId: 'generation-1',
  keyDomainSource: { kind: 'software', mnemonicWordCount: 24 },
  chainAccount: {
    id: 'chain-account-1',
    scope: {
      keyDomainId: 'wallet-1',
      accountId: 'account-1',
      chainId: 'eip155:1'
    },
    derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
    identity: {
      kind: 'account-identifier',
      value: '0x1111111111111111111111111111111111111111'
    },
    createdAt: 1_700_000_000_000
  }
}

const privateExecutionAddress = '0x9999999999999999999999999999999999999999'

const hardwareAccount = Object.freeze({
  ...account,
  keyDomainSource: Object.freeze({
    kind: 'hardware',
    vendor: 'keystone',
    firmwareProfile: 'multi-coin',
    capabilities: Object.freeze(['bitcoin', 'evm'])
  })
})

function harness(overrides = {}) {
  const {
    approvalSelectedIds,
    approvalReview,
    rpc: rpcOverrides,
    transferController: transferControllerOverrides,
    ...optionOverrides
  } = overrides
  let authorization = null
  let authorizationRevision = 0
  const approvalCalls = []
  const events = []
  const cancelledApprovalChains = []
  const rejectedTransfers = []
  const persistedOperations = []
  const preparedContractCalls = []
  const preparedTransfers = []
  const signerPreparePayloads = []
  const cancelledSigningCommands = []
  const rpcReads = []
  const privateTransferCalls = []
  const privateTransferExecutions = []
  const privateTransferCancellations = []
  let preparedSignerAddress = account.chainAccount.identity.value
  const manager = {
    async getAllConnections() {
      return authorization
        ? [{ origin: 'https://dapp.example', evmAuthorization: authorization }]
        : []
    },
    async getChainAuthorization(origin, chainId) {
      return authorization ? { chainId, ...authorization } : null
    },
    async getAuthorizationRevision() {
      return authorizationRevision
    },
    async setEvmAuthorizedAccounts(origin, tabInfo, accounts, binding, expectedRevision) {
      if (expectedRevision !== authorizationRevision) {
        throw new Error('Site authorization changed. Connect again.')
      }
      authorization = { accounts, binding }
    },
    async addEvmAuthorizedAccount(origin, chainId, accountRef) {
      if (!authorization) {
        throw new Error('Reconnect from the site to update this network permission')
      }
      authorization = {
        ...authorization,
        accounts: authorization.accounts.some(
          item => item.walletId === accountRef.walletId && item.accountId === accountRef.accountId
        )
          ? authorization.accounts
          : [...authorization.accounts, accountRef],
        binding: accountRef
      }
    },
    async removeEvmAuthorization() {
      authorization = null
      authorizationRevision += 1
    }
  }
  const approval = {
    async requestExternalApproval(origin, action, data, options) {
      approvalCalls.push({ origin, action, data })
      if (approvalReview && action === 'evmTransaction') {
        let revision = data.transferPrivacyRevision
        const decision = await approvalReview(data, {
          ...options,
          onEvmTransferPrivacyChange: options.onEvmTransferPrivacyChange
            ? async enabled => {
                const updated = await options.onEvmTransferPrivacyChange(enabled)
                revision = updated.transferPrivacyRevision
                return updated
              }
            : undefined
        })
        return { transferPrivacyRevision: revision, ...decision }
      }
      return {
        approved: true,
        requestId: `request-${approvalCalls.length}`,
        ...(data?.transferPrivacyRevision === undefined
          ? {}
          : { transferPrivacyRevision: data.transferPrivacyRevision }),
        ...(approvalSelectedIds === undefined ? {} : { selectedIds: approvalSelectedIds })
      }
    },
    async broadcastProviderEvent(origin, chainId, eventName, data) {
      events.push({ origin, chainId, eventName, data })
    },
    cancelPendingApprovals(origin, chainId) {
      cancelledApprovalChains.push({ origin, chainId })
      return 1
    }
  }
  const signer = {
    async prepare(keyDomainId, payload) {
      signerPreparePayloads.push({ keyDomainId, payload })
      preparedSignerAddress = payload.kind.startsWith('pea-')
        ? privateExecutionAddress
        : account.chainAccount.identity.value
      return {
        commandId: 'signing-1',
        chainId: payload.chainId,
        operation: 'message',
        summary: {
          schema: 'evm.personal-message.v1',
          chainId: payload.chainId,
          operation: 'message',
          review: { level: 'standard', issues: [] },
          fields: {
            signer: preparedSignerAddress,
            message: {
              encoding: 'utf8',
              value: 'Hello',
              byteLength: 5,
              sha256: '00'.repeat(32)
            }
          }
        },
        payloadFingerprint: { algorithm: 'sha256', digestHex: '00'.repeat(32) },
        execution: { kind: 'internal' },
        expiresAt: Date.now() + 60_000
      }
    },
    async confirm() {
      return {
        kind: 'signature',
        signature: { encoding: 'hex', value: `0x${'11'.repeat(65)}` },
        publicKey: `0x${'22'.repeat(65)}`,
        address: preparedSignerAddress
      }
    },
    async cancel(_keyDomainId, commandId) {
      cancelledSigningCommands.push(commandId)
    }
  }
  const transferController = {
    async prepare(...args) {
      preparedTransfers.push(args)
      return {
        graph: { root: { id: `0x${'33'.repeat(32)}` } },
        review: {
          chainId: 'eip155:1',
          operation: 'transaction',
          summary: { schema: 'evm.transaction.v1' },
          payloadFingerprint: { algorithm: 'sha256', digestHex: '44'.repeat(32) },
          expiresAt: Date.now() + 60_000
        }
      }
    },
    async prepareContractCall(intent) {
      preparedContractCalls.push(intent)
      return {
        graph: { root: { id: `0x${'33'.repeat(32)}` } },
        review: {
          chainId: 'eip155:1',
          operation: 'transaction',
          summary: { schema: 'evm.transaction.v1' },
          payloadFingerprint: { algorithm: 'sha256', digestHex: '44'.repeat(32) },
          expiresAt: Date.now() + 60_000
        }
      }
    },
    async approveForDApp(transactionId, _payloadFingerprint, authorize) {
      await authorize(account)
      return {
        status: 'broadcast',
        graph: {
          root: { id: transactionId },
          segments: [
            {
              role: 'origin',
              evidence: { transactionHash: `0x${'55'.repeat(32)}` }
            }
          ]
        }
      }
    },
    async reject(transactionId) {
      rejectedTransfers.push(transactionId)
    },
    ...transferControllerOverrides
  }
  const options = {
    network: EVM_NETWORKS.mainnet,
    manager,
    approval,
    loadActiveContext: async () => account,
    hasUnlockSession: async () => true,
    runActiveOperation: operation => operation(),
    transferController,
    privateTransfer: {
      async resumePending() {
        return null
      },
      async prepareExactOutput(input) {
        privateTransferCalls.push(input)
        await input.ensureIdentity()
        return {
          approvalData: {
            exactOutput: true,
            amountRaw: '2',
            minimumOutputRaw: input.intent.amountRaw,
            asset: { symbol: 'ETH', decimals: 18 }
          },
          async execute() {
            await input.ensureIdentity()
            privateTransferExecutions.push(input)
            return `0x${'55'.repeat(32)}`
          },
          async cancel() {
            privateTransferCancellations.push(input)
          }
        }
      },
      async send(input) {
        privateTransferCalls.push(input)
        await input.ensureIdentity()
        return `0x${'55'.repeat(32)}`
      }
    },
    operationStore: {
      put: async record => persistedOperations.push(record),
      delete: async transactionId => persistedOperations.push({ deleted: transactionId })
    },
    signer,
    rpc: {
      requestDAppRead: async () => '0x2a',
      getNativeBalance: async () => '42',
      getCode: async address => {
        rpcReads.push({ method: 'eth_getCode', address })
        return '0x6000'
      },
      call: async (call, blockTag) => {
        rpcReads.push({ method: 'eth_call', call, blockTag })
        return '0x1234'
      },
      getTransactionCount: async (address, blockTag) => {
        rpcReads.push({ method: 'eth_getTransactionCount', address, blockTag })
        return '7'
      },
      estimateGas: async call => {
        rpcReads.push({ method: 'eth_estimateGas', call })
        return '21000'
      },
      ...rpcOverrides
    },
    ...optionOverrides
  }
  return {
    handler: new BackgroundEvmDAppHandler(options),
    approvalCalls,
    events,
    cancelledApprovalChains,
    manager,
    rejectedTransfers,
    preparedContractCalls,
    preparedTransfers,
    signerPreparePayloads,
    cancelledSigningCommands,
    rpcReads,
    persistedOperations,
    privateTransferCalls,
    privateTransferExecutions,
    privateTransferCancellations,
    getAuthorization: () => authorization
  }
}

test.describe('Background EVM dApp handler', () => {
  test('only a reviewed reconnect exposes a different execution mode to an iframe', async () => {
    const storage = {}
    const manager = new DAppManager({
      get: async () => structuredClone(storage),
      set: async values => Object.assign(storage, structuredClone(values))
    })
    const origin = 'https://dapp.example'
    const frame = dappSiteKey(origin, 'https://top.example')
    const main = account.chainAccount.identity.value
    let identity = { mode: 'main', address: main }
    const { handler, events, approvalCalls, signerPreparePayloads } = harness({
      manager,
      resolveExecutionIdentity: async () => identity
    })
    const connect = { method: 'eth_requestAccounts' }
    const accounts = { method: 'eth_accounts' }
    await handler.request(connect, origin, {})
    await handler.request(connect, frame, {})
    identity = { mode: 'private', address: privateExecutionAddress }
    expect(await handler.request(accounts, origin, {})).toEqual([privateExecutionAddress])
    expect(await handler.request(accounts, frame, {})).toEqual([])
    await handler.notifyAccountsChanged(frame)
    expect(events.at(-1).data).toEqual([])
    await expect(
      handler.request(
        { method: 'personal_sign', params: ['0x12', privateExecutionAddress] },
        frame,
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(signerPreparePayloads).toHaveLength(0)
    expect(await handler.request(connect, frame, {})).toEqual([privateExecutionAddress])
    expect(approvalCalls.at(-1).data.executionMode).toBe('private')
    expect(await handler.getSessionAccounts(frame)).toEqual([privateExecutionAddress])
  })

  test('a replaced document cannot persist a connection or confirm a prepared message', async () => {
    const { handler, getAuthorization, cancelledSigningCommands } = harness()
    const origin = 'https://dapp.example'
    const expired = {
      sourceDocument: { check: () => Promise.reject(new Error('Document changed')) }
    }
    const connect = { method: 'eth_requestAccounts' }
    await expect(handler.request(connect, origin, expired)).rejects.toThrow('Document changed')
    expect(getAuthorization()).toBeNull()
    await handler.request(connect, origin, {})
    await expect(
      handler.request(
        { method: 'personal_sign', params: ['0x12', account.chainAccount.identity.value] },
        origin,
        expired
      )
    ).rejects.toThrow('Document changed')
    expect(cancelledSigningCommands).toEqual(['signing-1'])
  })

  test.describe('payments from ZEC', () => {
    const recipient = '0x2222222222222222222222222222222222222222'
    const token = '0x3333333333333333333333333333333333333333'
    const paidHash = `0x${'77'.repeat(32)}`
    const from = account.chainAccount.identity.value
    const transfer = {
      from,
      to: token,
      data: `0xa9059cbb${recipient.slice(2).padStart(64, '0')}${'64'.padStart(64, '0')}`
    }
    const purchase = { from, to: token, value: '0x64', data: '0x12345678' }

    async function run({
      code,
      balance = '0',
      decide = () => 'pay',
      transaction = transfer,
      earlier = null,
      failures = Infinity,
      rpc = {},
      pageOpen = [true]
    }) {
      const approvals = []
      const quotes = []
      const answered = []
      let sent = 0
      let nativeBalance = '0'
      const prepare = async () => {
        if (failures-- > 0) throw new EvmTransactionError(code, 'failed')
        return {
          graph: { root: { id: `0x${'33'.repeat(32)}` } },
          review: {
            chainId: 'eip155:1',
            operation: 'transaction',
            summary: { schema: 'evm.transaction.v1' },
            payloadFingerprint: { algorithm: 'sha256', digestHex: '44'.repeat(32) },
            expiresAt: Date.now() + 60_000
          }
        }
      }
      const state = harness({
        approval: {
          async requestExternalApproval(_origin, action, data, options) {
            approvals.push({ action, data })
            if (action !== 'evmZcashPayment') return { approved: true, requestId: 'request' }
            const decision = decide(data)
            // Extension messages drop undefined, which the window would take for a failure.
            if (decision === 'new') expect(await options.onSubmit(null)).toBeNull()
            if (decision === 'pay' && !data.paidHash) {
              expect(await options.onSubmit(data.quoteId)).toBeNull()
            }
            return { approved: decision !== 'reject', requestId: 'request' }
          }
        },
        ...(code && { transferController: { prepare, prepareContractCall: prepare } }),
        rpc: {
          call: async () => `0x${BigInt(balance).toString(16).padStart(64, '0')}`,
          getCode: async address => (address === token ? '0x6000' : '0x'),
          getNativeBalance: async () => nativeBalance,
          estimateGas: async () => '50000',
          requestDAppRead: async () => '0x3b9aca00',
          ...rpc
        },
        zcashPayment: {
          resume: async () => earlier,
          answered: async input => answered.push(input),
          recover: async () => {},
          prepare: async input => {
            quotes.push(input)
            let paid = false
            return {
              approvalData: () => ({ quoteId: 'quote-1', amountRaw: input.amountRaw }),
              select: async () => {},
              send: async quoteId => {
                expect(quoteId).toBe('quote-1')
                paid = true
                sent += 1
                nativeBalance = '1000000000000000000'
              },
              settle: async () => paidHash,
              close: async () => paid
            }
          }
        }
      })
      const origin = 'https://dapp.example'
      await state.handler.request({ method: 'eth_requestAccounts' }, origin, {})
      const result = await state.handler
        .request({ method: 'eth_sendTransaction', params: [transaction] }, origin, {
          isPageOpen: async () => (pageOpen.length > 1 ? pageOpen.shift() : pageOpen[0])
        })
        .then(
          value => ({ value }),
          error => ({ error })
        )
      return { ...result, approvals, quotes, answered, sent, handler: state.handler, origin }
    }

    test('covers a transfer the account cannot make, and nothing else', async () => {
      const short = await run({ code: 'simulation-failed', balance: '99' })
      expect(short.value).toBe(paidHash)
      expect(short.approvals.at(-1)).toMatchObject({
        action: 'evmZcashPayment',
        data: { amountRaw: '100' }
      })
      expect(short.quotes).toMatchObject([
        { purpose: 'payment', tokenContract: token, recipient, amountRaw: '100' }
      ])
      expect(short.answered).toHaveLength(1)

      expect((await run({ code: 'insufficient-funds', balance: '100' })).value).toBe(paidHash)

      const declined = await run({ code: 'insufficient-funds', decide: () => 'reject' })
      expect(declined.error).toMatchObject({ code: 4001 })
      expect(declined.sent).toBe(0)

      const covered = await run({ code: 'simulation-failed', balance: '100' })
      expect(covered.error.message).toContain('failed')
      const toContract = await run({
        code: 'insufficient-funds',
        transaction: { from, to: token, value: '0x64' }
      })
      expect(toContract.error).toMatchObject({ code: -32000 })
      const affordable = await run({})
      expect(affordable.approvals.at(-1).action).toBe('evmTransaction')
      expect([covered, toContract, affordable].flatMap(({ quotes }) => quotes)).toEqual([])
    })

    test('keeps the payment for later when the page closes, and never pays for a closed page', async () => {
      const code = 'insufficient-funds'
      const closed = await run({ code, pageOpen: [false] })
      expect(closed.error.message).toContain('closed')
      expect(closed.sent).toBe(0)

      const left = await run({ code, pageOpen: [true, false] })
      expect(left.error).toBeDefined()
      expect([left.sent, left.answered.length]).toEqual([1, 0])
    })

    test('asks before reusing a payment made while the site was closed', async () => {
      const earlier = { state: 'delivered', destinationHash: paidHash, approvalData: {} }
      const code = 'insufficient-funds'
      const reused = await run({ code, earlier })
      expect(reused.value).toBe(paidHash)
      expect(reused.approvals.at(-1).data).toMatchObject({ paidHash })
      expect([reused.sent, reused.answered.length]).toEqual([0, 1])

      // A window that closes on its own must not lose the payment.
      const ignored = await run({ code, earlier, decide: () => 'reject' })
      expect(ignored.error).toMatchObject({ code: 4001 })
      expect([ignored.sent, ignored.answered.length]).toEqual([0, 0])

      const again = await run({
        code,
        earlier,
        decide: data => (data.paidHash ? 'new' : 'pay')
      })
      expect(again.value).toBe(paidHash)
      expect(again.sent).toBe(1)
    })

    test('tops up the account for a contract call, then reviews the call itself', async () => {
      const funded = await run({
        code: 'insufficient-funds',
        failures: 1,
        transaction: purchase
      })
      expect(funded.quotes).toMatchObject([
        { purpose: 'funding', tokenContract: null, recipient: from, amountRaw: '200000000000100' }
      ])
      expect(funded.approvals.map(({ action }) => action).slice(-2)).toEqual([
        'evmZcashPayment',
        'evmTransaction'
      ])

      const stillShort = await run({ code: 'insufficient-funds', transaction: purchase })
      expect(stillShort.error).toMatchObject({ code: -32000 })
      expect(stillShort.sent).toBe(1)

      const doomed = await run({
        code: 'insufficient-funds',
        transaction: purchase,
        rpc: {
          estimateGas: async () => {
            throw new Error('execution reverted')
          }
        }
      })
      expect(doomed.error).toMatchObject({ code: -32000 })
      expect(doomed.quotes).toEqual([])
    })
  })

  test('returns code 4001 without granting EVM access when the user rejects connection', async () => {
    const state = harness({
      approval: {
        requestExternalApproval: async () => ({ approved: false, requestId: 'rejected' })
      }
    })
    await expect(
      state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).rejects.toMatchObject({ code: 4001 })
    expect(state.getAuthorization()).toBeNull()
  })

  test('suspends EVM account exposure until the newly active account connects', async () => {
    let activeContext = account
    const previousAddress = account.chainAccount.identity.value
    const activeAddress = '0x2222222222222222222222222222222222222222'
    const state = harness({
      loadActiveContext: async () => activeContext,
      listAccounts: async () => [
        {
          id: JSON.stringify(['wallet-1', 'account-1']),
          label: 'Account 1',
          reference: { walletId: 'wallet-1', accountId: 'account-1' },
          address: previousAddress
        }
      ]
    })
    const origin = 'https://dapp.example'
    await state.handler.request({ method: 'eth_requestAccounts' }, origin, {})
    activeContext = {
      ...account,
      chainAccount: {
        ...account.chainAccount,
        scope: { ...account.chainAccount.scope, accountId: 'account-2' },
        identity: {
          kind: 'account-identifier',
          value: activeAddress
        }
      }
    }
    await state.handler.notifyAccountsChanged()
    expect(state.events.at(-1)).toEqual({
      origin,
      chainId: 'evm',
      eventName: 'accountsChanged',
      data: []
    })
    await expect(state.handler.request({ method: 'eth_accounts' }, origin, {})).resolves.toEqual([])
    await expect(
      state.handler.request({ method: 'wallet_getPermissions' }, origin, {})
    ).resolves.toEqual([])
    const sendFromPreviousAccount = () =>
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [{ from: previousAddress, to: activeAddress, value: '0x1' }]
        },
        origin,
        {}
      )
    await expect(sendFromPreviousAccount()).rejects.toMatchObject({ code: 4100 })

    await state.handler.connectCurrentAccountToDApp(origin)
    expect(state.getAuthorization()).toEqual({
      accounts: [
        { walletId: 'wallet-1', accountId: 'account-1' },
        { walletId: 'wallet-1', accountId: 'account-2' }
      ],
      binding: { walletId: 'wallet-1', accountId: 'account-2' }
    })
    expect(state.events.at(-1)).toEqual({
      origin,
      chainId: 'evm',
      eventName: 'accountsChanged',
      data: [activeAddress, previousAddress]
    })
    await expect(sendFromPreviousAccount()).rejects.toMatchObject({ code: 4100 })

    const locked = harness({ hasUnlockSession: async () => false })
    await expect(locked.handler.connectCurrentAccountToDApp(origin)).rejects.toMatchObject({
      code: 4100
    })
    expect(locked.getAuthorization()).toBeNull()

    const unconnected = harness()
    await expect(unconnected.handler.connectCurrentAccountToDApp(origin)).rejects.toThrow(
      'Reconnect from the site to update this network permission'
    )
  })

  test('enables a disabled EVM network only after a valid connection approval', async () => {
    const origin = 'https://dapp.example'
    const reference = { walletId: 'wallet-1', accountId: 'account-1' }
    let enabled = false
    let approved = false
    let revokeBeforeCommit = false
    let state
    state = harness({
      loadActiveContext: async () => (enabled ? account : null),
      readDisabledNetworkAccount: async () => account,
      enableAccountNetwork: async selected => {
        expect(selected).toEqual(reference)
        enabled = true
      },
      approval: {
        requestExternalApproval: async (_origin, action, data) => {
          expect(action).toBe('evmConnect')
          expect(data.enableNetwork).toMatchObject({ label: EVM_NETWORKS.mainnet.displayName })
          expect(enabled).toBe(false)
          expect(state.getAuthorization()).toBeNull()
          if (revokeBeforeCommit) await state.manager.removeEvmAuthorization(origin)
          return { approved, requestId: 'connect-disabled-evm' }
        }
      }
    })
    const connect = () => state.handler.request({ method: 'eth_requestAccounts' }, origin, {})

    await expect(connect()).rejects.toMatchObject({ code: 4001 })
    expect(enabled).toBe(false)
    approved = true
    revokeBeforeCommit = true
    await expect(connect()).rejects.toMatchObject({ code: 4100 })
    expect(enabled).toBe(false)
    revokeBeforeCommit = false
    await expect(connect()).resolves.toEqual([account.chainAccount.identity.value])
    expect(enabled).toBe(true)
    expect(state.getAuthorization()).toEqual({ accounts: [reference], binding: reference })
  })

  test('grants one shared EVM account after explicit approval', async () => {
    const { handler, approvalCalls, getAuthorization, manager } = harness()

    await expect(
      handler.request({ method: 'eth_accounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([])
    await expect(
      handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {
        title: 'DApp',
        favIconUrl: 'https://dapp.example/icon.png',
        pageUrl: 'https://dapp.example/swap'
      })
    ).resolves.toEqual([account.chainAccount.identity.value])
    expect(approvalCalls).toHaveLength(1)
    expect(approvalCalls[0].action).toBe('evmConnect')
    expect(approvalCalls[0].data.chainName).toBe('EVM')
    expect(approvalCalls[0].data.favicon).toBe('https://dapp.example/icon.png')
    expect(approvalCalls[0].data.faviconPageUrl).toBe('https://dapp.example/swap')
    expect(getAuthorization()).toEqual({
      accounts: [{ walletId: 'wallet-1', accountId: 'account-1' }],
      binding: { walletId: 'wallet-1', accountId: 'account-1' }
    })
    const bsc = harness({
      network: BUILTIN_EVM_NETWORKS.mainnet.find(network => network.chainId === 'eip155:56'),
      manager,
      loadActiveContext: async () => ({
        ...account,
        chainAccount: {
          ...account.chainAccount,
          scope: { ...account.chainAccount.scope, chainId: 'eip155:56' }
        }
      })
    })
    await expect(
      bsc.handler.request({ method: 'eth_accounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([account.chainAccount.identity.value])
    await expect(
      bsc.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([account.chainAccount.identity.value])
    expect(bsc.approvalCalls).toHaveLength(0)
  })

  test('persists and returns every explicitly selected EVM account', async () => {
    const secondAddress = '0x2222222222222222222222222222222222222222'
    const currentId = JSON.stringify(['wallet-1', 'account-1'])
    const secondId = JSON.stringify(['wallet-2', 'account-2'])
    const state = harness({
      approvalSelectedIds: [currentId, secondId],
      listAccounts: async () => [
        {
          id: currentId,
          label: 'Wallet 1 · Account 1',
          reference: { walletId: 'wallet-1', accountId: 'account-1' },
          address: account.chainAccount.identity.value
        },
        {
          id: secondId,
          label: 'Wallet 2 · Account 2',
          reference: { walletId: 'wallet-2', accountId: 'account-2' },
          address: secondAddress
        }
      ]
    })

    await expect(
      state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([account.chainAccount.identity.value, secondAddress])
    await expect(
      state.handler.request({ method: 'eth_accounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([account.chainAccount.identity.value, secondAddress])
    expect(state.getAuthorization()).toEqual({
      accounts: [
        { walletId: 'wallet-1', accountId: 'account-1' },
        { walletId: 'wallet-2', accountId: 'account-2' }
      ],
      binding: { walletId: 'wallet-1', accountId: 'account-1' }
    })
    expect(state.approvalCalls[0].data.accounts[0].required).toBe(true)
  })

  test('rejects a manipulated selection that removes the current EVM account', async () => {
    const secondId = JSON.stringify(['wallet-2', 'account-2'])
    const state = harness({
      approvalSelectedIds: [secondId],
      listAccounts: async () => [
        {
          id: JSON.stringify(['wallet-1', 'account-1']),
          label: 'Wallet 1 · Account 1',
          reference: { walletId: 'wallet-1', accountId: 'account-1' },
          address: account.chainAccount.identity.value
        },
        {
          id: secondId,
          label: 'Wallet 2 · Account 2',
          reference: { walletId: 'wallet-2', accountId: 'account-2' },
          address: '0x2222222222222222222222222222222222222222'
        }
      ]
    })

    await expect(
      state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.getAuthorization()).toBeNull()
  })

  test('does not persist a connection approved after the active Account changed', async () => {
    const changedAccount = {
      ...account,
      chainAccount: {
        ...account.chainAccount,
        id: 'chain-account-2',
        scope: { ...account.chainAccount.scope, accountId: 'account-2' },
        derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/1" },
        identity: {
          kind: 'account-identifier',
          value: '0x2222222222222222222222222222222222222222'
        }
      }
    }
    let active = account
    const state = harness({
      loadActiveContext: async () => active,
      runActiveOperation: async operation => {
        active = changedAccount
        return operation()
      }
    })

    await expect(
      state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.getAuthorization()).toBeNull()
  })

  test('does not restore permission from an approval completed after revocation', async () => {
    let resumeApproval
    let approvalRequested
    const requested = new Promise(resolve => {
      approvalRequested = resolve
    })
    const state = harness({
      approval: {
        requestExternalApproval: async () => {
          approvalRequested()
          return new Promise(resolve => {
            resumeApproval = () => resolve({ approved: true, requestId: 'late-approval' })
          })
        }
      }
    })
    const pending = state.handler.request(
      { method: 'eth_requestAccounts' },
      'https://dapp.example',
      {}
    )
    await requested
    await state.manager.removeEvmAuthorization('https://dapp.example')
    resumeApproval()
    await expect(pending).rejects.toThrow('Site authorization changed. Connect again.')
    expect(state.getAuthorization()).toBeNull()
  })

  test('hides accounts while locked without deleting the persistent permission', async () => {
    let unlocked = true
    const state = harness({ hasUnlockSession: async () => unlocked })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    unlocked = false

    await expect(
      state.handler.request({ method: 'eth_accounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([])
    expect(state.getAuthorization()).not.toBeNull()
  })

  test('revokes shared EVM permission after persistence and cancels its approvals', async () => {
    const state = harness()
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        { method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] },
        'https://dapp.example',
        {}
      )
    ).resolves.toBeNull()
    expect(state.getAuthorization()).toBeNull()
    expect(state.cancelledApprovalChains).toEqual([
      { origin: 'https://dapp.example', chainId: 'evm' }
    ])
    expect(state.events.at(-1)).toEqual({
      origin: 'https://dapp.example',
      chainId: 'evm',
      eventName: 'accountsChanged',
      data: []
    })
  })

  test('keeps EVM permission and approval state when revoke persistence fails', async () => {
    const state = harness()
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    state.manager.removeEvmAuthorization = async () => {
      throw new Error('storage unavailable')
    }

    await expect(
      state.handler.request(
        { method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] },
        'https://dapp.example',
        {}
      )
    ).rejects.toThrow('storage unavailable')
    expect(state.getAuthorization()).not.toBeNull()
    expect(state.cancelledApprovalChains).toEqual([])
    expect(state.events).toEqual([])
  })

  test('forwards public JSON-RPC reads without requiring account permission', async () => {
    const calls = []
    const { handler } = harness({
      rpc: {
        requestDAppRead: async (method, params) => {
          calls.push({ method, params })
          return method === 'eth_getBalance' ? '0x2a' : '0x1234'
        }
      }
    })
    await expect(
      handler.request(
        { method: 'eth_getBalance', params: [account.chainAccount.identity.value, 'latest'] },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x2a')
    await expect(
      handler.request(
        {
          method: 'eth_call',
          params: { to: '0x2222222222222222222222222222222222222222', data: '0x' }
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x1234')
    expect(calls).toEqual([
      {
        method: 'eth_getBalance',
        params: [account.chainAccount.identity.value, 'latest']
      },
      {
        method: 'eth_call',
        params: { to: '0x2222222222222222222222222222222222222222', data: '0x' }
      }
    ])
  })

  test('preserves validated JSON-RPC errors for dApps', async () => {
    const { handler } = harness({
      rpc: {
        requestDAppRead: async () => {
          throw new EvmRpcError('rpc-error', 'EVM RPC request failed', {
            code: -32602,
            message: 'invalid block parameter'
          })
        }
      }
    })

    await expect(
      handler.request({ method: 'eth_getBalance', params: [] }, 'https://dapp.example', {})
    ).rejects.toMatchObject({ code: -32602, message: 'invalid block parameter' })
  })

  test('forwards bounded public contract reads on the active EVM network', async () => {
    const state = harness()

    await expect(
      state.handler.request(
        {
          method: 'eth_getCode',
          params: ['0x2222222222222222222222222222222222222222', 'latest']
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x6000')
    await expect(
      state.handler.request(
        {
          method: 'eth_call',
          params: [
            {
              to: '0x2222222222222222222222222222222222222222',
              data: '0x12345678'
            },
            'latest'
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x1234')

    expect(state.rpcReads).toEqual([
      {
        method: 'eth_getCode',
        address: '0x2222222222222222222222222222222222222222'
      },
      {
        method: 'eth_call',
        call: {
          to: '0x2222222222222222222222222222222222222222',
          valueRaw: '0',
          data: '0x12345678'
        },
        blockTag: 'latest'
      }
    ])
  })

  test('binds DeFi reads and transaction preflight to the Private Execution Address', async () => {
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode: 'private',
        address: privateExecutionAddress
      })
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_call',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              data: '0x12345678'
            },
            'pending'
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x1234')
    await expect(
      state.handler.request(
        {
          method: 'eth_getTransactionCount',
          params: [privateExecutionAddress, 'pending']
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x7')
    await expect(
      state.handler.request(
        {
          method: 'eth_estimateGas',
          params: [
            {
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1',
              data: '0x'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x5208')

    expect(state.rpcReads).toEqual([
      {
        method: 'eth_call',
        call: {
          from: privateExecutionAddress,
          to: '0x2222222222222222222222222222222222222222',
          valueRaw: '0',
          data: '0x12345678'
        },
        blockTag: 'pending'
      },
      {
        method: 'eth_getTransactionCount',
        address: privateExecutionAddress,
        blockTag: 'pending'
      },
      {
        method: 'eth_estimateGas',
        call: {
          from: privateExecutionAddress,
          to: '0x2222222222222222222222222222222222222222',
          valueRaw: '1',
          data: '0x'
        }
      }
    ])
  })

  test('does not let a Private connection read or preflight as the Main Address', async () => {
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode: 'private',
        address: privateExecutionAddress
      })
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_call',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222'
            },
            'latest'
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    await expect(
      state.handler.request(
        {
          method: 'eth_getTransactionCount',
          params: [account.chainAccount.identity.value, 'latest']
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.rpcReads).toEqual([])
  })

  test('rejects unbounded DeFi read parameters before reaching the RPC endpoint', async () => {
    const state = harness()
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_call',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              gas: '0x5208'
            },
            'latest'
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4200 })
    await expect(
      state.handler.request(
        {
          method: 'eth_getCode',
          params: ['0x2222222222222222222222222222222222222222', '0x1']
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: -32602 })
    expect(state.rpcReads).toEqual([])
  })

  test('routes account discovery, balance reads, and account events through the effective identity', async () => {
    const balanceReads = []
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode: 'private',
        address: privateExecutionAddress
      }),
      rpc: {
        getNativeBalance: async address => {
          balanceReads.push(address)
          return '42'
        }
      }
    })

    await expect(
      state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([privateExecutionAddress])
    await expect(
      state.handler.request(
        { method: 'eth_getBalance', params: [privateExecutionAddress, 'latest'] },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe('0x2a')
    await state.handler.notifyAccountsChanged()

    expect(balanceReads).toEqual([privateExecutionAddress])
    expect(state.approvalCalls[0]).toMatchObject({
      action: 'evmConnect',
      data: { address: privateExecutionAddress, executionMode: 'private' }
    })
    expect(state.events.at(-1)).toEqual({
      origin: 'https://dapp.example',
      chainId: 'evm',
      eventName: 'accountsChanged',
      data: [privateExecutionAddress]
    })
  })

  test('limits a wallet-side account event to the requested site', async () => {
    const state = harness()
    const origin = 'https://dapp.example'
    const other = 'https://other.example'
    await state.handler.request({ method: 'eth_requestAccounts' }, origin, {})
    const getAllConnections = state.manager.getAllConnections.bind(state.manager)
    state.manager.getAllConnections = async () => {
      const connections = await getAllConnections()
      return [...connections, { ...connections[0], origin: other }]
    }
    state.events.length = 0
    await state.handler.notifyAccountsChanged(origin)
    expect(
      state.events.filter(event => event.eventName === 'accountsChanged').map(event => event.origin)
    ).toEqual([origin])
    state.events.length = 0
    await state.handler.notifyAccountsChanged()
    expect(
      state.events.filter(event => event.eventName === 'accountsChanged').map(event => event.origin)
    ).toEqual([origin, other])
  })

  test('routes Private transactions and messages to the PEA execution context', async () => {
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode: 'private',
        address: privateExecutionAddress
      }),
      transferController: {
        async approveForDApp(transactionId, _fingerprint, authorize) {
          await authorize(account)
          return {
            status: 'broadcast',
            graph: {
              root: { id: transactionId, status: 'broadcast' },
              segments: [
                {
                  role: 'origin',
                  target: { kind: 'onchain' },
                  status: 'broadcast',
                  evidence: { transactionHash: `0x${'55'.repeat(32)}` }
                }
              ]
            }
          }
        }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe(`0x${'55'.repeat(32)}`)
    await expect(
      state.handler.request(
        { method: 'personal_sign', params: ['0x48656c6c6f', privateExecutionAddress] },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe(`0x${'11'.repeat(65)}`)

    expect(state.preparedTransfers).toHaveLength(1)
    expect(state.preparedTransfers[0][0]).toMatchObject({
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '1'
    })
    expect(state.preparedTransfers[0][4]).toMatchObject({
      kind: 'pea',
      address: privateExecutionAddress,
      addressIndex: 0
    })
    expect(state.privateTransferCalls).toHaveLength(0)
    expect(state.approvalCalls[1].data).toMatchObject({
      executionMode: 'private',
      sendPrivately: false,
      privacyTransferAvailable: true
    })
    expect(state.signerPreparePayloads[0].payload).toMatchObject({
      kind: 'pea-evm-personal-message',
      chainId: 'eip155:1',
      addressIndex: 0
    })
    expect(state.approvalCalls.map(call => call.action)).toEqual([
      'evmConnect',
      'evmTransaction',
      'evmMessage'
    ])
  })

  test('executes the exact-output route only after Private transfer opt-in', async () => {
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode: 'private',
        address: privateExecutionAddress
      }),
      rpc: { getCode: async () => '0x' },
      approvalReview: async (data, options) => {
        expect(data.sendPrivately).toBe(false)
        const updated = await options.onEvmTransferPrivacyChange(true)
        expect(updated).toMatchObject({
          sendPrivately: true,
          feeEditingAvailable: false,
          privateTransfer: { exactOutput: true, minimumOutputRaw: '1' }
        })
        return { approved: true, requestId: 'private-review' }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        { pageUrl: 'https://dapp.example/swap' }
      )
    ).resolves.toBe(`0x${'55'.repeat(32)}`)

    expect(state.privateTransferCalls).toHaveLength(1)
    expect(state.privateTransferExecutions).toHaveLength(1)
    expect(state.approvalCalls.map(call => call.action)).toEqual(['evmConnect', 'evmTransaction'])
  })

  for (const scenario of [
    'failed quote',
    'contract recipient',
    'cancel',
    'switch off',
    'account changed',
    'stale review',
    'missing review'
  ]) {
    test(`Private transfer selection handles ${scenario} without executing an unapproved route`, async () => {
      let directSends = 0
      let mode = 'private'
      const state = harness({
        resolveExecutionIdentity: async () => ({
          mode,
          address:
            mode === 'private' ? privateExecutionAddress : account.chainAccount.identity.value
        }),
        rpc: { getCode: async () => (scenario === 'contract recipient' ? '0x6000' : '0x') },
        ...(scenario === 'failed quote'
          ? {
              privateTransfer: {
                resumePending: async () => null,
                prepareExactOutput: async () => {
                  throw new Error('Provider unavailable')
                }
              }
            }
          : {}),
        transferController: {
          async approveForDApp(id, fingerprint, authorize) {
            await authorize(account)
            directSends += 1
            return {
              status: 'broadcast',
              graph: {
                root: { id },
                segments: [
                  { role: 'origin', evidence: { transactionHash: `0x${'55'.repeat(32)}` } }
                ]
              }
            }
          }
        },
        approvalReview: async (_data, options) => {
          const updated = await options.onEvmTransferPrivacyChange(true)
          if (scenario === 'failed quote' || scenario === 'contract recipient') {
            expect(updated.sendPrivately).toBe(true)
            expect(updated.privacyError).toBeTruthy()
          }
          if (scenario === 'switch off') {
            const direct = await options.onEvmTransferPrivacyChange(false)
            expect(direct).toMatchObject({ sendPrivately: false, privateTransfer: null })
          }
          if (scenario === 'account changed') mode = 'main'
          return {
            approved: scenario !== 'cancel',
            requestId: 'privacy-review',
            ...(scenario === 'stale review' ? { transferPrivacyRevision: 0 } : {}),
            ...(scenario === 'missing review' ? { transferPrivacyRevision: undefined } : {})
          }
        }
      })
      await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
      const request = state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
      if (scenario === 'switch off') await expect(request).resolves.toBe(`0x${'55'.repeat(32)}`)
      else await expect(request).rejects.toThrow()
      expect(directSends).toBe(scenario === 'switch off' ? 1 : 0)
      expect(state.privateTransferExecutions).toHaveLength(0)
      if (
        scenario === 'cancel' ||
        scenario === 'switch off' ||
        scenario === 'account changed' ||
        scenario === 'stale review' ||
        scenario === 'missing review'
      ) {
        expect(state.privateTransferCancellations).toHaveLength(1)
      }
    })
  }

  test('resumes a pending private payment before offering the new direct default', async () => {
    const state = harness({
      resolveExecutionIdentity: async () => ({ mode: 'private', address: privateExecutionAddress }),
      privateTransfer: { resumePending: async () => `0x${'66'.repeat(32)}` }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe(`0x${'66'.repeat(32)}`)
    expect(state.preparedTransfers).toHaveLength(0)
    expect(state.approvalCalls.map(call => call.action)).toEqual(['evmConnect'])
  })

  test('does not return a recovered Private payment after its account changes', async () => {
    let mode = 'private'
    const state = harness({
      resolveExecutionIdentity: async () => ({
        mode,
        address: mode === 'private' ? privateExecutionAddress : account.chainAccount.identity.value
      }),
      privateTransfer: {
        async resumePending() {
          mode = 'main'
          return `0x${'66'.repeat(32)}`
        }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: privateExecutionAddress,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.preparedTransfers).toHaveLength(0)
  })

  test('requires a separate approval for messages and returns the WASM signature', async () => {
    const { handler, approvalCalls } = harness()
    await handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      handler.request(
        {
          method: 'personal_sign',
          params: ['0x48656c6c6f', account.chainAccount.identity.value]
        },
        'https://dapp.example',
        {
          favIconUrl: 'https://dapp.example/icon.png',
          pageUrl: 'https://dapp.example/sign'
        }
      )
    ).resolves.toBe(`0x${'11'.repeat(65)}`)
    expect(approvalCalls.map(call => call.action)).toEqual(['evmConnect', 'evmMessage'])
    expect(approvalCalls.at(-1).data).toMatchObject({
      favicon: 'https://dapp.example/icon.png',
      faviconPageUrl: 'https://dapp.example/sign'
    })
  })

  test('cancels an approved message command when the active Account changed', async () => {
    const changedAccount = {
      ...account,
      chainAccount: {
        ...account.chainAccount,
        id: 'chain-account-2',
        scope: { ...account.chainAccount.scope, accountId: 'account-2' },
        derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/1" },
        identity: {
          kind: 'account-identifier',
          value: '0x2222222222222222222222222222222222222222'
        }
      }
    }
    let active = account
    const state = harness({
      loadActiveContext: async () => active,
      approval: {
        requestExternalApproval: async (_origin, action) => {
          if (action === 'evmMessage') active = changedAccount
          return { approved: true, requestId: action }
        },
        broadcastProviderEvent: async () => {}
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'personal_sign',
          params: ['0x48656c6c6f', account.chainAccount.identity.value]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.cancelledSigningCommands).toEqual(['signing-1'])
  })

  test('cancels an approved message command after its EVM runtime was replaced', async () => {
    let handler
    const state = harness({
      approval: {
        requestExternalApproval: async (_origin, action) => {
          if (action === 'evmMessage') handler.deactivate()
          return { approved: true, requestId: action }
        },
        broadcastProviderEvent: async () => {}
      }
    })
    handler = state.handler
    await handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      handler.request(
        {
          method: 'personal_sign',
          params: ['0x48656c6c6f', account.chainAccount.identity.value]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4901 })
    expect(state.cancelledSigningCommands).toEqual(['signing-1'])
  })

  test('does not return a signature when the unlock session ends during confirmation', async () => {
    let unlocked = true
    const cancelledSigningCommands = []
    const state = harness({
      hasUnlockSession: async () => unlocked,
      signer: {
        prepare: async () => ({
          commandId: 'signing-session-ended',
          chainId: account.chainAccount.scope.chainId,
          operation: 'message',
          summary: {},
          payloadFingerprint: { algorithm: 'sha256', digestHex: '00'.repeat(32) },
          execution: { kind: 'internal' },
          expiresAt: Date.now() + 60_000
        }),
        confirm: async () => {
          unlocked = false
          return {
            kind: 'signature',
            signature: { encoding: 'hex', value: `0x${'11'.repeat(65)}` },
            publicKey: `0x${'22'.repeat(65)}`,
            address: account.chainAccount.identity.value
          }
        },
        cancel: async (_keyDomainId, commandId) => cancelledSigningCommands.push(commandId)
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'personal_sign',
          params: ['0x48656c6c6f', account.chainAccount.identity.value]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(cancelledSigningCommands).toEqual(['signing-session-ended'])
  })

  test('returns the signed network transaction hash after transfer approval', async () => {
    const { handler, approvalCalls, persistedOperations } = harness()
    await handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        { pageUrl: 'https://dapp.example/send' }
      )
    ).resolves.toBe(`0x${'55'.repeat(32)}`)
    expect(approvalCalls.map(call => call.action)).toEqual(['evmConnect', 'evmTransaction'])
    expect(approvalCalls.at(-1).data).toMatchObject({
      faviconPageUrl: 'https://dapp.example/send'
    })
  })

  test('re-prepares the immutable EVM review when the user changes the fee tier', async () => {
    const prepareCalls = []
    const estimateCalls = []
    const rejected = []
    let approvedTransactionId = null
    const makeReview = index => ({
      graph: { root: { id: `transaction:evm:fee-${index}` } },
      review: {
        chainId: 'eip155:1',
        operation: 'transaction',
        summary: { schema: 'evm.transaction.v1' },
        payloadFingerprint: { algorithm: 'sha256', digestHex: `${index}`.repeat(64) },
        expiresAt: Date.now() + 60_000
      }
    })
    const state = harness({
      approval: {
        async requestExternalApproval(_origin, action, data, options) {
          if (action === 'evmTransaction') {
            const previews = await options.onEvmFeeTierPreviews()
            expect(previews).toEqual({
              low: '1000',
              standard: '2000',
              fast: '3000'
            })
            expect(prepareCalls).toHaveLength(1)
            const updated = await options.onNetworkFeeTierChange('fast')
            expect(updated.feeTier).toBe('fast')
            expect(updated.review).not.toBe(data.review)
          }
          return { approved: true, requestId: action }
        },
        async broadcastProviderEvent() {},
        cancelPendingApprovals() {
          return 0
        }
      },
      transferController: {
        async estimateTransferFee(_intent, selection) {
          estimateCalls.push(selection)
          return {
            maximumFeeWei: String((['low', 'standard', 'fast'].indexOf(selection.tier) + 1) * 1000)
          }
        },
        async prepare(...args) {
          prepareCalls.push(args)
          return makeReview(prepareCalls.length)
        },
        async approveForDApp(transactionId, _fingerprint, authorize) {
          approvedTransactionId = transactionId
          await authorize(account)
          return {
            status: 'broadcast',
            graph: {
              root: { id: transactionId },
              segments: [{ role: 'origin', evidence: { transactionHash: `0x${'55'.repeat(32)}` } }]
            }
          }
        },
        async reject(transactionId) {
          rejected.push(transactionId)
        }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    await state.handler.request(
      {
        method: 'eth_sendTransaction',
        params: [
          {
            from: account.chainAccount.identity.value,
            to: '0x2222222222222222222222222222222222222222',
            value: '0x1'
          }
        ]
      },
      'https://dapp.example',
      {}
    )

    expect(prepareCalls).toHaveLength(2)
    expect(estimateCalls).toEqual([
      { kind: 'tier', tier: 'low' },
      { kind: 'tier', tier: 'standard' },
      { kind: 'tier', tier: 'fast' }
    ])
    expect(prepareCalls[1][2]).toEqual({ kind: 'tier', tier: 'fast' })
    expect(rejected).toEqual(['transaction:evm:fee-1'])
    expect(approvedTransactionId).toBe('transaction:evm:fee-2')
  })

  test('releases a fee replacement prepared after its approval was rejected', async () => {
    const rejected = []
    let completePreparation
    let feeUpdateResult
    let prepareCount = 0
    const makeReview = id => ({
      graph: { root: { id } },
      review: {
        chainId: 'eip155:1',
        operation: 'transaction',
        summary: { schema: 'evm.transaction.v1' },
        payloadFingerprint: { algorithm: 'sha256', digestHex: '44'.repeat(32) },
        expiresAt: Date.now() + 60_000
      }
    })
    const state = harness({
      approval: {
        async requestExternalApproval(_origin, action, _data, options) {
          if (action === 'evmTransaction') {
            feeUpdateResult = options.onNetworkFeeTierChange('fast').then(
              () => null,
              error => error
            )
            return { approved: false, requestId: action }
          }
          return { approved: true, requestId: action }
        },
        async broadcastProviderEvent() {},
        cancelPendingApprovals() {
          return 0
        }
      },
      transferController: {
        async prepare() {
          prepareCount += 1
          if (prepareCount === 1) return makeReview('transaction:evm:original')
          return new Promise(resolve => {
            completePreparation = () => resolve(makeReview('transaction:evm:replacement'))
          })
        },
        async reject(transactionId) {
          rejected.push(transactionId)
        }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4001 })

    completePreparation()
    expect((await feeUpdateResult).message).toBe('Approval request is no longer active')
    expect(rejected).toEqual(['transaction:evm:original', 'transaction:evm:replacement'])
  })

  test('submits a simulated arbitrary contract call through the transaction approval boundary', async () => {
    const { handler, approvalCalls, preparedContractCalls } = harness()
    await handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x0',
              data: '0x12345678aabbccdd',
              gas: '0x5208'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBe(`0x${'55'.repeat(32)}`)
    expect(preparedContractCalls).toEqual([
      {
        chainId: 'eip155:1',
        contractAddress: '0x2222222222222222222222222222222222222222',
        valueRaw: '0',
        calldata: '0x12345678aabbccdd'
      }
    ])
    expect(approvalCalls.at(-1)).toMatchObject({
      action: 'evmTransaction',
      data: { token: null, intent: preparedContractCalls[0] }
    })
  })

  test('reports a blocked send queue without opening or persisting a signing review', async () => {
    const notices = []
    const { handler, approvalCalls, persistedOperations } = harness({
      onSendQueueBlocked: async reason => notices.push(reason),
      transferController: {
        prepareContractCall: async () => {
          throw new EvmTransactionError('nonce-recovery-required', 'Internal nonce details')
        }
      }
    })
    const origin = 'https://dapp.example'
    await handler.request({ method: 'eth_requestAccounts' }, origin, {})

    await expect(
      handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              data: '0x12345678aabbccdd'
            }
          ]
        },
        origin,
        {}
      )
    ).rejects.toMatchObject({ code: -32000, message: expect.stringContaining('Open Activity') })
    expect(approvalCalls.map(call => call.action)).toEqual(['evmConnect'])
    expect(persistedOperations).toEqual([])
    expect(notices).toEqual(['nonce-recovery-required'])
  })

  test('rejects and releases a prepared transfer when permission is revoked after approval', async () => {
    let state
    state = harness({
      approval: {
        async requestExternalApproval(_origin, action) {
          if (action === 'evmTransaction') await state.manager.removeEvmAuthorization()
          return { approved: true, requestId: action }
        },
        async broadcastProviderEvent() {},
        cancelPendingApprovals() {
          return 0
        }
      }
    })
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})

    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4100 })
    expect(state.rejectedTransfers).toEqual([`0x${'33'.repeat(32)}`])
  })

  test('allows Keystone account discovery but rejects dApp signing before any software signer call', async () => {
    let transferPrepareCalls = 0
    let signerPrepareCalls = 0
    const { handler, approvalCalls } = harness({
      loadActiveContext: async () => hardwareAccount,
      transferController: {
        prepare: async () => {
          transferPrepareCalls += 1
          throw new Error('must not prepare a hardware dApp transfer')
        }
      },
      signer: {
        prepare: async () => {
          signerPrepareCalls += 1
          throw new Error('must not prepare a hardware dApp signature')
        }
      }
    })
    await expect(
      handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    ).resolves.toEqual([account.chainAccount.identity.value])
    await expect(
      handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({
      code: 4200,
      message: 'Keystone EVM signing is available only from the Noir Wallet transaction screen.'
    })
    await expect(
      handler.request(
        {
          method: 'personal_sign',
          params: ['0x48656c6c6f', account.chainAccount.identity.value]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4200 })
    const typedData = JSON.stringify({
      types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], Mail: [] },
      primaryType: 'Mail',
      domain: { chainId: 1 },
      message: {}
    })
    await expect(
      handler.request(
        {
          method: 'eth_signTypedData_v4',
          params: [account.chainAccount.identity.value, typedData]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4200 })
    expect(transferPrepareCalls).toBe(0)
    expect(signerPrepareCalls).toBe(0)
    expect(approvalCalls.map(call => call.action)).toEqual(['evmConnect'])
  })

  test('rejects a denied transaction and cancels its prepared transfer', async () => {
    const state = harness()
    await state.handler.request({ method: 'eth_requestAccounts' }, 'https://dapp.example', {})
    state.handler = new BackgroundEvmDAppHandler({
      network: EVM_NETWORKS.mainnet,
      manager: {
        getAllConnections: async () => [],
        getAuthorizationRevision: async () => 0,
        getChainAuthorization: async (origin, chainId) => ({
          chainId,
          ...state.getAuthorization()
        }),
        setEvmAuthorizedAccounts: async () => {},
        removeEvmAuthorization: async () => {}
      },
      approval: {
        requestExternalApproval: async () => ({ approved: false, requestId: 'denied' }),
        broadcastProviderEvent: async () => {}
      },
      loadActiveContext: async () => account,
      hasUnlockSession: async () => true,
      runActiveOperation: operation => operation(),
      transferController: {
        prepare: async () => ({
          graph: { root: { id: `0x${'33'.repeat(32)}` } },
          review: {
            chainId: 'eip155:1',
            operation: 'transaction',
            summary: {},
            payloadFingerprint: { algorithm: 'sha256', digestHex: '44'.repeat(32) },
            expiresAt: Date.now() + 60_000
          }
        }),
        approve: async () => {
          throw new Error('must not approve')
        },
        reject: async transactionId => state.rejectedTransfers.push(transactionId)
      },
      operationStore: {
        put: async record => state.persistedOperations.push(record),
        delete: async transactionId => state.persistedOperations.push({ deleted: transactionId })
      },
      signer: {},
      rpc: { requestDAppRead: async () => '0x0' }
    })

    await expect(
      state.handler.request(
        {
          method: 'eth_sendTransaction',
          params: [
            {
              from: account.chainAccount.identity.value,
              to: '0x2222222222222222222222222222222222222222',
              value: '0x1'
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4001 })
    expect(state.rejectedTransfers).toEqual([`0x${'33'.repeat(32)}`])
    expect(state.persistedOperations).toEqual([
      expect.objectContaining({ origin: 'https://dapp.example' }),
      { deleted: `0x${'33'.repeat(32)}` }
    ])
  })

  test('delegates configured chain switches and fails closed without a switch coordinator', async () => {
    const switches = []
    const { handler } = harness({
      switchNetwork: async (requested, origin, action, tabInfo) =>
        switches.push({ requested, origin, action, tabInfo })
    })
    await expect(
      handler.request(
        { method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] },
        'https://dapp.example',
        {}
      )
    ).resolves.toBeNull()
    await expect(
      handler.request(
        { method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] },
        'https://dapp.example',
        { pageUrl: 'https://dapp.example/network' }
      )
    ).resolves.toBeNull()
    expect(switches).toEqual([
      {
        requested: { chainId: '0xaa36a7', numericChainId: 11155111 },
        origin: 'https://dapp.example',
        action: 'switch',
        tabInfo: { pageUrl: 'https://dapp.example/network' }
      }
    ])
    await expect(
      handler.request(
        {
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: '0x7a69',
              chainName: 'Local EVM',
              nativeCurrency: { name: 'Local Ether', symbol: 'LETH', decimals: 18 },
              rpcUrls: ['http://localhost:8545']
            }
          ]
        },
        'https://dapp.example',
        {}
      )
    ).resolves.toBeNull()
    expect(switches.at(-1)).toMatchObject({
      requested: { chainId: '0x7a69', numericChainId: 31337 },
      origin: 'https://dapp.example',
      action: 'add'
    })

    const fixed = harness().handler
    await expect(
      fixed.request(
        { method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] },
        'https://dapp.example',
        {}
      )
    ).rejects.toMatchObject({ code: 4902 })
  })

  test('broadcasts chain changes only to origins with an EVM authorization', async () => {
    const events = []
    const manager = {
      async getAllConnections() {
        return [
          {
            origin: 'https://evm.example',
            chainAuthorizations: [
              {
                chainId: 'eip155:1',
                accounts: [{ walletId: 'wallet-1', accountId: 'account-1' }],
                binding: { walletId: 'wallet-1', accountId: 'account-1' }
              }
            ]
          },
          {
            origin: 'https://bitcoin.example',
            chainAuthorizations: [
              {
                chainId: 'bip122:000000000019d6689c085ae165831e93',
                accounts: [{ walletId: 'wallet-1', accountId: 'account-1' }],
                binding: { walletId: 'wallet-1', accountId: 'account-1' }
              }
            ]
          },
          {
            origin: 'https://zcash.example',
            boundWalletId: 'wallet-1',
            boundAccountId: 'account-1'
          },
          {
            origin: 'https://corrupt.example',
            chainAuthorizations: [{ chainId: 'eip155:1' }]
          }
        ]
      },
      async getChainAuthorization() {
        return null
      },
      async getAuthorizationRevision() {
        return 0
      },
      async setEvmAuthorizedAccounts() {},
      async removeEvmAuthorization() {}
    }
    const state = harness({
      manager,
      approval: {
        async requestExternalApproval() {
          return { approved: true, requestId: 'unused' }
        },
        async broadcastProviderEvent(origin, chainId, eventName, data) {
          events.push({ origin, chainId, eventName, data })
        }
      }
    })

    await state.handler.notifyChainChanged(11155111)
    expect(events).toEqual([
      {
        origin: 'https://evm.example',
        chainId: 'evm',
        eventName: 'chainChanged',
        data: '0xaa36a7'
      }
    ])
  })

  test('clears an origin authorized only on the previous chain after a network switch', async () => {
    const active = {
      ...account,
      chainAccount: {
        ...account.chainAccount,
        scope: { ...account.chainAccount.scope, chainId: 'eip155:11155111' }
      }
    }
    const authorizations = new Map([
      [
        'https://previous.example',
        {
          chainId: 'eip155:1',
          accounts: [{ walletId: 'wallet-1', accountId: 'account-1' }],
          binding: { walletId: 'wallet-1', accountId: 'account-1' }
        }
      ],
      [
        'https://current.example',
        {
          chainId: 'eip155:11155111',
          accounts: [{ walletId: 'wallet-1', accountId: 'account-1' }],
          binding: { walletId: 'wallet-1', accountId: 'account-1' }
        }
      ]
    ])
    const events = []
    const state = harness({
      network: EVM_NETWORKS.testnet,
      loadActiveContext: async () => active,
      manager: {
        async getAllConnections() {
          return [...authorizations].map(([origin, authorization]) => ({
            origin,
            chainAuthorizations: [authorization]
          }))
        },
        async getChainAuthorization(origin, chainId) {
          const authorization = authorizations.get(origin)
          return authorization?.chainId === chainId ? authorization : null
        },
        async getAuthorizationRevision() {
          return 0
        },
        async setEvmAuthorizedAccounts() {},
        async removeEvmAuthorization() {}
      },
      approval: {
        async requestExternalApproval() {
          return { approved: true, requestId: 'unused' }
        },
        async broadcastProviderEvent(origin, chainId, eventName, data) {
          events.push({ origin, chainId, eventName, data })
        }
      }
    })

    await state.handler.notifyAccountsChanged()
    expect(events).toEqual([
      {
        origin: 'https://previous.example',
        chainId: 'evm',
        eventName: 'accountsChanged',
        data: []
      },
      {
        origin: 'https://current.example',
        chainId: 'evm',
        eventName: 'accountsChanged',
        data: [account.chainAccount.identity.value]
      }
    ])
  })
})

test('a page that stopped waiting has not heard the answer to its payment', async () => {
  const messages = []
  const previous = globalThis.chrome
  globalThis.chrome = {
    tabs: {
      sendMessage: async (...args) => {
        messages.push(args)
        return true
      }
    }
  }
  const sender = { tab: { id: 7 }, frameId: 0, documentId: 'page' }
  const askedAgo = (method, minutes) =>
    isRequestingPageOpen(sender, method, Date.now() - minutes * 60_000)
  try {
    expect(await askedAgo('eth_sendTransaction', 40)).toBe(true)
    expect(messages[0][1]).toMatchObject({ type: 'NOIR_PAGE_CHECK', since: expect.any(Number) })
    expect(await askedAgo('eth_sendTransaction', 45)).toBe(false)
    expect(await askedAgo('wallet_invokeMethod', 4)).toBe(true)
    expect(await askedAgo('wallet_invokeMethod', 5)).toBe(false)
  } finally {
    globalThis.chrome = previous
  }
})
