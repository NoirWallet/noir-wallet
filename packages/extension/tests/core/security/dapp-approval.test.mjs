import assert from 'node:assert/strict'
import { after, test } from 'node:test'

const extensionId = 'abcdefghijklmnopabcdefghijklmnop'
const listeners = new Set()
const storage = {
  async get() {
    return {}
  },
  async set() {},
  async remove() {}
}
let approvalUrl = ''
let notifyApprovalOpened
let approvalWindowCreates = 0
let approvalWindowFocuses = 0
const connectListeners = new Set()
let approvalWindowRemovals = 0

function waitForApprovalOpened() {
  return new Promise(resolve => {
    notifyApprovalOpened = resolve
  })
}

globalThis.location = {
  href: `chrome-extension://${extensionId}/index.html`,
  pathname: '/index.html'
}
globalThis.chrome = {
  storage: {
    local: storage,
    session: storage,
    onChanged: { addListener() {} }
  },
  runtime: {
    id: extensionId,
    ContextType: { TAB: 'TAB', POPUP: 'POPUP' },
    getURL: path => `chrome-extension://${extensionId}${path}`,
    async getContexts() {
      return []
    },
    onMessage: {
      addListener(listener) {
        listeners.add(listener)
      },
      removeListener(listener) {
        listeners.delete(listener)
      }
    },
    onConnect: {
      addListener(listener) {
        connectListeners.add(listener)
      },
      removeListener(listener) {
        connectListeners.delete(listener)
      }
    }
  },
  windows: {
    async getLastFocused() {
      return null
    },
    create(options, callback) {
      approvalWindowCreates += 1
      approvalUrl = options.url
      callback({ id: 7 })
      notifyApprovalOpened?.()
      notifyApprovalOpened = undefined
    },
    async update() {
      approvalWindowFocuses += 1
    },
    async remove() {
      approvalWindowRemovals += 1
    }
  }
}

const [{ DAppHandler }, { pendingRequestsManager }] = await Promise.all([
  import('../../../src/background/dapp-handler.ts'),
  import('../../../src/background/pending-requests.ts')
])

after(() => {
  pendingRequestsManager.cancelAll()
  delete globalThis.chrome
  delete globalThis.location
})

function sendApprovalMessage(requestId, message) {
  const sender = {
    id: extensionId,
    origin: `chrome-extension://${extensionId}`,
    url: `chrome-extension://${extensionId}/index.html#/approval?requestId=${requestId}`,
    tab: { id: 1, windowId: 7 }
  }
  return new Promise(resolve => {
    const listener = [...listeners][0]
    assert.ok(listener, 'approval listener is registered')
    listener({ ...message, requestId }, sender, resolve)
  })
}

test('an uncertain dApp ZEC send reports pending and monitors the original transaction', async context => {
  const { transactionRecorder } = await import('../../../src/background/transaction-recorder.ts')
  const { backgroundZcashWalletRuntime: runtime } =
    await import('../../../src/background/zcash-wallet-runtime.ts')
  const { zcashTxMonitor } = await import('../../../src/background/zcash-tx-monitor.ts')
  const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
  const { TRANSACTION_PENDING_MESSAGE } =
    await import('../../../src/lib/transaction-status-copy.ts')
  const handler = new DAppHandler()
  const scope = { walletId: 'wallet', accountId: 'account', accountKey: 'mainnet_wallet_account' }
  const hash = 'ab'.repeat(32)
  const sendTransaction = context.mock.fn(async () => ({
    status: 'unknown',
    txIds: [hash],
    finalTxId: hash,
    transactions: [{ txId: hash, status: 'unknown' }]
  }))
  const messages = []
  chrome.runtime.sendMessage = async message => messages.push(message)
  context.after(() => {
    delete chrome.runtime.sendMessage
  })
  const { credentialSession } = await import('../../../src/background/credential-session.ts')
  const bound = {
    ...scope,
    revision: 1,
    wallet: { keySource: 'software' },
    account: { derivationIndex: 0, addresses: { shielded: 'source' } }
  }
  context.mock.method(credentialSession, 'getUnlockEpoch', async () => 'unlocked')
  context.mock.method(handler, 'ensurePermission', async () => bound)
  context.mock.method(handler, 'getBoundZcashAccount', async () => bound)
  context.mock.method(handler, 'ensureApprovedAccountContext', async () => {})
  const approval = context.mock.method(handler, 'requestUserApprovalWithId', async () => ({
    ...scope,
    approved: true,
    requestId: 'request',
    feeTier: 'standard',
    marginalFeeZats: 5000,
    feeQuoteId: 'quote',
    feeZats: 10000
  }))
  context.mock.method(useWalletStore, 'getState', () => ({
    currentNetwork: 'mainnet',
    currentWalletId: scope.walletId,
    currentAccountId: scope.accountId,
    getWallet: () => bound.wallet,
    getAccount: () => bound.account
  }))
  context.mock.method(runtime, 'prepareDAppAccount', async () => {})
  const core = { sendTransaction }
  context.mock.method(runtime, 'getWalletCore', async () => core)
  const add = context.mock.method(
    transactionRecorder,
    'addTransaction',
    async ({ transaction }) => ({ ...transaction, id: 'original' })
  )
  const update = context.mock.method(transactionRecorder, 'updateTransaction', async () => {})
  const recover = context.mock.method(zcashTxMonitor, 'recoverUncertainSend', async () => {})

  const to = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const payment = { to, fundingSource: 'shielded', amount: '0.1' }
  await assert.rejects(handler.sendTransaction('https://dapp.example', payment, {}), {
    message: TRANSACTION_PENDING_MESSAGE,
    data: { status: 'unknown', txid: hash }
  })
  assert.equal(sendTransaction.mock.callCount(), 1)
  assert.deepEqual(sendTransaction.mock.calls[0].arguments[4], {
    accountKey: scope.accountKey,
    transactionId: 'original'
  })
  assert.equal(update.mock.callCount(), 0)
  const [account, id, error] = recover.mock.calls[0].arguments
  assert.deepEqual([account, id, error.txId], [scope, 'original', hash])
  assert.deepEqual(
    messages.find(message => message.type === 'DAPP_TX_RESULT'),
    {
      type: 'DAPP_TX_RESULT',
      requestId: 'request',
      success: false,
      completionPending: true,
      error: TRANSACTION_PENDING_MESSAGE
    }
  )

  const sourceAddress = 'default-bonsai'
  const quoteId = 'a'.repeat(64)
  bound.account.addresses.bonsai = sourceAddress
  core.quoteBonsaiTransfer = async () => ({ amountZats: '900000', feeZats: '10000', quoteId })
  context.mock.method(runtime, 'resolveNu8PaymentSource', async () => 0)
  context.mock.method(runtime, 'prepareNu8Send', async () => () => {})
  context.mock.method(transactionRecorder, 'claimBackgroundSend', async ({ authorize }) =>
    authorize(add.mock.calls.at(-1).arguments[0].transaction)
  )
  approval.mock.mockImplementation(async () => ({
    ...scope,
    approved: true,
    requestId: 'shield',
    feeZats: 10000
  }))
  await assert.rejects(handler.sendTransaction('https://dapp.example', 'shieldBonsai', {}), {
    message: TRANSACTION_PENDING_MESSAGE
  })
  assert.equal(sendTransaction.mock.callCount(), 2)
  const [params, fee, , , , , execution] = sendTransaction.mock.calls[1].arguments
  assert.deepEqual(
    [params.to, params.amount, params.fundingSource, fee],
    ['source', '0.009', 'bonsai', '10000']
  )
  assert.deepEqual(execution, {
    kind: 'bonsai',
    receiverIndex: 0,
    sourceAddress,
    quoteId,
    max: true
  })
  assert.equal(recover.mock.callCount(), 2)
  assert.equal(update.mock.callCount(), 0)
})

test('clearing Zcash permissions preserves pending approvals for other chains', async () => {
  const handler = new DAppHandler()
  const actions = [
    'connect',
    'evmConnect',
    'bitcoinConnect',
    'solanaConnect',
    'nearConnect',
    'multichainConnect'
  ]
  const requestIds = actions.map(action =>
    pendingRequestsManager.create(
      'https://dapp.example',
      action,
      {},
      'wallet',
      'account',
      'mainnet',
      0
    )
  )
  try {
    handler.clearPermissions()
    assert.equal(pendingRequestsManager.get(requestIds[0]), null)
    for (const id of requestIds.slice(1)) assert.ok(pendingRequestsManager.get(id))
  } finally {
    for (const id of requestIds) pendingRequestsManager.cancel(id)
  }
})

test('repeated connection focuses one approval and cancellation allows a fresh request', async () => {
  const handler = new DAppHandler()
  const createdBefore = approvalWindowCreates
  const focusedBefore = approvalWindowFocuses
  const opened = waitForApprovalOpened()
  const first = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
    accounts: []
  })
  await opened
  const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(requestId)

  const second = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
    accounts: []
  })
  assert.equal(
    (
      await sendApprovalMessage(requestId, {
        type: 'DAPP_APPROVAL_RESULT',
        success: false
      })
    ).success,
    true
  )
  assert.deepEqual(await Promise.all([first, second]), [
    { approved: false, requestId },
    { approved: false, requestId }
  ])
  assert.equal(approvalWindowCreates - createdBefore, 1)
  assert.equal(approvalWindowFocuses - focusedBefore, 1)
  assert.equal(listeners.size, 0)

  const reopened = waitForApprovalOpened()
  const retry = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
    accounts: []
  })
  await reopened
  const nextRequestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(nextRequestId)
  assert.notEqual(nextRequestId, requestId)
  await sendApprovalMessage(nextRequestId, { type: 'DAPP_APPROVAL_RESULT', success: false })
  assert.equal((await retry).approved, false)
  assert.equal(listeners.size, 0)
})

test('an unanswered payment expires without being reported as a user rejection', async context => {
  const handler = new DAppHandler()
  const bound = { walletId: 'wallet', accountId: 'account', revision: 1 }
  const request = (action, options) =>
    handler.requestExternalApproval('https://dapp.example', action, {}, options)
  const { APPROVAL_WINDOW_TIMEOUT_MS } = await import('../../../src/background/pending-requests.ts')
  context.mock.method(handler, 'getBoundZcashAccount', async () => bound)
  context.mock.timers.enable({ apis: ['setTimeout'] })

  const expireApproval = async () => {
    while (listeners.size === 0) {
      context.mock.timers.tick(100)
      await new Promise(resolve => setImmediate(resolve))
    }
    context.mock.timers.tick(APPROVAL_WINDOW_TIMEOUT_MS)
  }

  const payment = assert.rejects(request('sendTransaction'), /expired without an answer/)
  await expireApproval()
  await payment

  const connection = request('evmConnect')
  await expireApproval()
  assert.equal((await connection).approved, false)
  assert.equal(listeners.size, 0)
})

test('cancellation before window creation does not install approval listeners', async () => {
  const handler = new DAppHandler()
  const originalCreate = chrome.windows.create
  chrome.windows.create = (options, callback) => {
    approvalUrl = options.url
    const requestId = new URLSearchParams(options.url.split('?')[1]).get('requestId')
    assert.ok(requestId)
    pendingRequestsManager.cancel(requestId)
    callback({ id: 7 })
  }
  try {
    const decision = await handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    assert.equal(decision.approved, false)
    assert.equal(listeners.size, 0)
  } finally {
    chrome.windows.create = originalCreate
  }
})

test('approval popup retries invalid bounds and reports creation failure without user rejection', async () => {
  const handler = new DAppHandler()
  const originalGetLastFocused = chrome.windows.getLastFocused
  const originalCreate = chrome.windows.create
  const options = []
  chrome.windows.getLastFocused = async () => ({ left: 1000, top: 0, width: 1440 })
  chrome.windows.create = (createOptions, callback) => {
    options.push(createOptions)
    approvalUrl = createOptions.url
    if (options.length === 1) {
      chrome.runtime.lastError = {
        message:
          'Invalid value for bounds. Bounds must be at least 50% within visible screen space.'
      }
      callback(undefined)
      delete chrome.runtime.lastError
      return
    }
    callback({ id: 7 })
    notifyApprovalOpened?.()
    notifyApprovalOpened = undefined
  }
  try {
    const opened = waitForApprovalOpened()
    const approval = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    await opened
    const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
    assert.ok(requestId)
    assert.equal(options.length, 2)
    assert.equal(typeof options[0].left, 'number')
    assert.equal(Object.hasOwn(options[1], 'left'), false)
    assert.equal(Object.hasOwn(options[1], 'top'), false)
    await sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: false })
    assert.equal((await approval).approved, false)

    chrome.windows.create = (createOptions, callback) => {
      approvalUrl = createOptions.url
      chrome.runtime.lastError = { message: 'Window creation failed.' }
      callback(undefined)
      delete chrome.runtime.lastError
    }
    await assert.rejects(
      handler.requestExternalApproval('https://dapp.example', 'evmConnect', { accounts: [] }),
      /Wallet approval window could not be opened/
    )
    const failedRequestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
    assert.equal(pendingRequestsManager.get(failedRequestId), null)
    assert.equal(listeners.size, 0)
  } finally {
    chrome.windows.getLastFocused = originalGetLastFocused
    chrome.windows.create = originalCreate
    delete chrome.runtime.lastError
  }
})

test('concurrent connection requests from different sites leave only the later approval', async () => {
  const handler = new DAppHandler()
  const createdBefore = approvalWindowCreates
  const firstOpened = waitForApprovalOpened()
  const first = handler.requestExternalApproval('https://first.example', 'evmConnect', {
    accounts: []
  })
  const second = handler.requestExternalApproval('https://second.example', 'evmConnect', {
    accounts: []
  })
  await firstOpened
  const firstRequestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(firstRequestId)
  const secondOpened = waitForApprovalOpened()
  await secondOpened
  const secondRequestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(secondRequestId)
  assert.notEqual(secondRequestId, firstRequestId)
  assert.equal(approvalWindowCreates - createdBefore, 2)
  assert.equal((await first).approved, false)
  assert.equal(pendingRequestsManager.get(firstRequestId), null)
  assert.ok(pendingRequestsManager.get(secondRequestId))
  assert.equal(listeners.size, 1)
  await sendApprovalMessage(secondRequestId, { type: 'DAPP_APPROVAL_RESULT', success: false })
  assert.equal((await second).approved, false)
  assert.equal(listeners.size, 0)
})

test('approval cannot complete while its transaction fee review is changing', async () => {
  let completeFeeUpdate
  const feeUpdate = new Promise(resolve => {
    completeFeeUpdate = resolve
  })
  let completeCustomFeeUpdate
  const customFeeUpdate = new Promise(resolve => {
    completeCustomFeeUpdate = resolve
  })
  let completePrivacyUpdate
  const privacyUpdate = new Promise(resolve => {
    completePrivacyUpdate = resolve
  })
  const handler = new DAppHandler()
  const approvalOpened = waitForApprovalOpened()
  const approval = handler.requestExternalApproval(
    'https://dapp.example',
    'evmTransaction',
    { feeTier: 'standard' },
    {
      onNetworkFeeTierChange: () => feeUpdate,
      onEvmFeeSelectionChange: () => customFeeUpdate,
      onEvmTransferPrivacyChange: () => privacyUpdate
    }
  )
  await approvalOpened
  const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(requestId)

  const pendingFeeResponse = sendApprovalMessage(requestId, {
    type: 'DAPP_NETWORK_FEE_TIER_CHANGE',
    feeTier: 'fast'
  })
  assert.deepEqual(
    await sendApprovalMessage(requestId, {
      type: 'DAPP_APPROVAL_RESULT',
      success: true
    }),
    { error: 'Wait for the network fee update to complete' }
  )
  assert.deepEqual(
    await sendApprovalMessage(requestId, {
      type: 'DAPP_EVM_FEE_SELECTION_CHANGE',
      feeSelection: { kind: 'tier', tier: 'low' }
    }),
    { error: 'Wait for the network fee update to complete' }
  )

  const updatedData = { feeTier: 'fast' }
  completeFeeUpdate(updatedData)
  assert.deepEqual(await pendingFeeResponse, { data: updatedData })
  const pendingCustomFeeResponse = sendApprovalMessage(requestId, {
    type: 'DAPP_EVM_FEE_SELECTION_CHANGE',
    feeSelection: { kind: 'tier', tier: 'low' }
  })
  assert.deepEqual(
    await sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: true }),
    { error: 'Wait for the network fee update to complete' }
  )
  const customData = { feeSelection: { kind: 'tier', tier: 'low' } }
  completeCustomFeeUpdate(customData)
  assert.deepEqual(await pendingCustomFeeResponse, { data: customData })
  const pendingPrivacyResponse = sendApprovalMessage(requestId, {
    type: 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE',
    enabled: true
  })
  assert.deepEqual(
    await sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: true }),
    { error: 'Wait for the network fee update to complete' }
  )
  assert.deepEqual(
    await sendApprovalMessage(requestId, {
      type: 'DAPP_EVM_FEE_SELECTION_CHANGE',
      feeSelection: { kind: 'tier', tier: 'fast' }
    }),
    { error: 'Wait for the network fee update to complete' }
  )
  const privateData = {
    sendPrivately: true,
    transferPrivacyRevision: 1,
    privateTransfer: { amountRaw: '101' }
  }
  completePrivacyUpdate(privateData)
  assert.deepEqual(await pendingPrivacyResponse, { data: privateData })
  assert.deepEqual(
    await sendApprovalMessage(requestId, {
      type: 'DAPP_APPROVAL_RESULT',
      success: true,
      transferPrivacyRevision: privateData.transferPrivacyRevision
    }),
    { success: true }
  )
  assert.deepEqual(await approval, {
    approved: true,
    requestId,
    transferPrivacyRevision: 1
  })
  assert.equal(listeners.size, 0)
})

test('rejection cancels an approval during privacy preparation and discards its late review', async () => {
  let completePrivacyUpdate
  const privacyUpdate = new Promise(resolve => {
    completePrivacyUpdate = resolve
  })
  const handler = new DAppHandler()
  const approvalOpened = waitForApprovalOpened()
  const approval = handler.requestExternalApproval(
    'https://dapp.example',
    'evmTransaction',
    { sendPrivately: false },
    { onEvmTransferPrivacyChange: () => privacyUpdate }
  )
  await approvalOpened
  const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  assert.ok(requestId)

  const pendingPrivacyResponse = sendApprovalMessage(requestId, {
    type: 'DAPP_EVM_TRANSFER_PRIVACY_CHANGE',
    enabled: true
  })
  assert.deepEqual(
    await sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: false }),
    { success: true }
  )
  assert.equal((await approval).approved, false)
  assert.equal(listeners.size, 0)
  completePrivacyUpdate({ sendPrivately: true })
  assert.deepEqual(await pendingPrivacyResponse, { error: 'Approval request is no longer active' })
  assert.equal(pendingRequestsManager.get(requestId), null)
})

test(
  'a window that finishes the request itself keeps it open until a submit goes through',
  { timeout: 10_000 },
  async () => {
    const submitted = []
    const handler = new DAppHandler()
    const approvalOpened = waitForApprovalOpened()
    const approval = handler.requestExternalApproval(
      'https://app.zknoir.com',
      'taskKeyExport',
      { taskSequence: 4 },
      {
        onSubmit: async payload => {
          submitted.push(payload)
          if (payload.password !== 'right') throw new Error('Incorrect password')
          return { file: 'the key file' }
        }
      }
    )
    await approvalOpened
    const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
    const removalsBefore = approvalWindowRemovals

    // A failed submit answers the window with why, and the request stays open.
    assert.deepEqual(
      await sendApprovalMessage(requestId, {
        type: 'DAPP_APPROVAL_SUBMIT',
        payload: { password: 'wrong' }
      }),
      { error: 'Incorrect password' }
    )
    assert.ok(pendingRequestsManager.get(requestId))
    // One that goes through approves the request and answers only the window, which stays open.
    assert.deepEqual(
      await sendApprovalMessage(requestId, {
        type: 'DAPP_APPROVAL_SUBMIT',
        payload: { password: 'right' }
      }),
      { data: { file: 'the key file' } }
    )
    assert.deepEqual(await approval, { approved: true, requestId })
    assert.deepEqual(submitted, [{ password: 'wrong' }, { password: 'right' }])
    assert.equal(approvalWindowRemovals, removalsBefore)
    assert.equal(pendingRequestsManager.get(requestId), null)
    assert.equal(listeners.size, 0)
  }
)

test('a changed Shield deposit fee keeps the same approval pending until the displayed fee is confirmed', async () => {
  const review = { networkFee: '0.0002', networkFeeExpiresAt: String(Date.now() + 60_000) }
  const opened = waitForApprovalOpened()
  const approval = new DAppHandler().requestExternalApproval(
    'https://dapp.example',
    'shieldReceive',
    {},
    {
      shieldDeposit: {
        refresh: async () => review,
        confirm: async displayedFee => (displayedFee === review.networkFee ? undefined : review)
      }
    }
  )
  await opened
  const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
  const confirm = feeZats =>
    sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: true, feeZats })
  assert.deepEqual(
    await sendApprovalMessage(requestId, { type: 'REFRESH_SHIELD_DEPOSIT_FEE' }),
    review
  )
  assert.deepEqual(await confirm(10_000), { review })
  assert.ok(pendingRequestsManager.get(requestId))
  assert.deepEqual(await confirm(20_000), { success: true })
  assert.equal((await approval).approved, true)
  assert.equal(pendingRequestsManager.get(requestId), null)
})

function sidePanelPort(documentId) {
  const messageListeners = new Set()
  const disconnectListeners = new Set()
  const port = {
    name: 'extension-prompt-surface',
    messageListeners,
    sender: {
      id: extensionId,
      documentId,
      url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    },
    sent: [],
    postMessage(message) {
      this.sent.push(message)
      if (message.type === 'SHOW_PROMPT') {
        for (const listener of messageListeners) {
          listener({ type: 'ROUTE', path: message.route })
        }
      }
    },
    onMessage: {
      addListener(listener) {
        messageListeners.add(listener)
      },
      removeListener(listener) {
        messageListeners.delete(listener)
      }
    },
    onDisconnect: {
      addListener(listener) {
        disconnectListeners.add(listener)
      },
      removeListener(listener) {
        disconnectListeners.delete(listener)
      }
    },
    disconnect() {
      for (const listener of disconnectListeners) listener()
    }
  }
  for (const listener of connectListeners) listener(port)
  for (const listener of messageListeners) {
    listener({ type: 'REGISTER', windowId: 4 })
  }
  return port
}

test('an open side panel receives the approval instead of a popup', async () => {
  const handler = new DAppHandler()
  const originalGetLastFocused = chrome.windows.getLastFocused
  const originalGetContexts = chrome.runtime.getContexts
  const createdBefore = approvalWindowCreates
  let port
  chrome.windows.getLastFocused = async () => {
    port = sidePanelPort('side-panel-doc')
    return { id: 4, type: 'normal', left: 0, top: 0, width: 800 }
  }
  chrome.runtime.getContexts = async () => [
    {
      contextType: 'SIDE_PANEL',
      windowId: 4,
      documentId: 'side-panel-doc',
      documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
  ]
  try {
    const approval = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    const shown = await new Promise(resolve => {
      const started = Date.now()
      const timer = setInterval(() => {
        const message = port?.sent.find(entry => entry.type === 'SHOW_PROMPT')
        if (message || Date.now() - started > 1000) {
          clearInterval(timer)
          resolve(message)
        }
      }, 10)
    })
    assert.equal(shown?.type, 'SHOW_PROMPT')
    assert.equal(approvalWindowCreates - createdBefore, 0)
    const requestId = new URLSearchParams(shown.route.split('?')[1]).get('requestId')
    const sender = {
      id: extensionId,
      documentId: 'side-panel-doc',
      origin: `chrome-extension://${extensionId}`,
      url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
    let rejected = false
    ;[...listeners][0](
      { type: 'DAPP_APPROVAL_RESULT', requestId, success: false },
      { ...sender, documentId: 'other-doc' },
      () => {
        rejected = true
      }
    )
    assert.equal(rejected, false)
    assert.equal(pendingRequestsManager.get(requestId) === null, false)
    assert.equal(
      (
        await new Promise(resolve => {
          ;[...listeners][0](
            { type: 'DAPP_APPROVAL_RESULT', requestId, success: false },
            sender,
            resolve
          )
        })
      ).success,
      true
    )
    assert.equal((await approval).approved, false)
  } finally {
    port?.disconnect()
    chrome.windows.getLastFocused = originalGetLastFocused
    chrome.runtime.getContexts = originalGetContexts
  }
})

test('a side panel approves connect when the runtime message has no document id', async () => {
  const handler = new DAppHandler()
  const originalGetLastFocused = chrome.windows.getLastFocused
  const originalGetContexts = chrome.runtime.getContexts
  let port
  chrome.windows.getLastFocused = async () => {
    port = sidePanelPort('side-panel-doc')
    return { id: 4, type: 'normal', left: 0, top: 0, width: 800 }
  }
  chrome.runtime.getContexts = async () => [
    {
      contextType: 'SIDE_PANEL',
      windowId: 4,
      documentId: 'context-doc',
      documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
  ]
  try {
    const approval = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    const shown = await new Promise(resolve => {
      const started = Date.now()
      const timer = setInterval(() => {
        const message = port?.sent.find(entry => entry.type === 'SHOW_PROMPT')
        if (message || Date.now() - started > 1000) {
          clearInterval(timer)
          resolve(message)
        }
      }, 10)
    })
    assert.equal(shown?.type, 'SHOW_PROMPT')
    const requestId = new URLSearchParams(shown.route.split('?')[1]).get('requestId')
    const sender = {
      id: extensionId,
      origin: `chrome-extension://${extensionId}`,
      url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
    for (const listener of port.messageListeners) {
      listener({ type: 'REGISTER', windowId: 91 })
    }
    assert.equal(
      (
        await new Promise(resolve => {
          ;[...listeners][0](
            { type: 'DAPP_APPROVAL_RESULT', requestId, success: false },
            sender,
            resolve
          )
        })
      ).success,
      true
    )
    assert.equal((await approval).approved, false)
  } finally {
    port?.disconnect()
    chrome.windows.getLastFocused = originalGetLastFocused
    chrome.runtime.getContexts = originalGetContexts
  }
})

test('a side panel in another window still opens a popup', async () => {
  const handler = new DAppHandler()
  const originalGetLastFocused = chrome.windows.getLastFocused
  const originalGetContexts = chrome.runtime.getContexts
  const createdBefore = approvalWindowCreates
  chrome.windows.getLastFocused = async () => ({
    id: 4,
    type: 'normal',
    left: 10,
    top: 10,
    width: 900
  })
  chrome.runtime.getContexts = async () => [
    {
      contextType: 'SIDE_PANEL',
      windowId: 9,
      documentId: 'other-window',
      documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
  ]
  const opened = waitForApprovalOpened()
  try {
    const approval = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    await opened
    assert.equal(approvalWindowCreates - createdBefore, 1)
    const requestId = new URLSearchParams(approvalUrl.split('?')[1]).get('requestId')
    await sendApprovalMessage(requestId, { type: 'DAPP_APPROVAL_RESULT', success: false })
    assert.equal((await approval).approved, false)
  } finally {
    chrome.windows.getLastFocused = originalGetLastFocused
    chrome.runtime.getContexts = originalGetContexts
  }
})

test('closing the side panel cancels the approval', async () => {
  const handler = new DAppHandler()
  const originalGetLastFocused = chrome.windows.getLastFocused
  const originalGetContexts = chrome.runtime.getContexts
  let port
  chrome.windows.getLastFocused = async () => {
    port = sidePanelPort('side-panel-doc')
    return { id: 4, type: 'normal', left: 0, top: 0, width: 800 }
  }
  chrome.runtime.getContexts = async () => [
    {
      contextType: 'SIDE_PANEL',
      windowId: 4,
      documentId: 'side-panel-doc',
      documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
    }
  ]
  try {
    const approval = handler.requestExternalApproval('https://dapp.example', 'evmConnect', {
      accounts: []
    })
    await new Promise((resolve, reject) => {
      const started = Date.now()
      const timer = setInterval(() => {
        if (port?.sent.some(entry => entry.type === 'SHOW_PROMPT')) {
          clearInterval(timer)
          resolve()
        } else if (Date.now() - started > 2000) {
          clearInterval(timer)
          reject(new Error('side panel prompt was not shown'))
        }
      }, 10)
    })
    port?.disconnect()
    assert.equal((await approval).approved, false)
    assert.equal(listeners.size, 0)
  } finally {
    chrome.windows.getLastFocused = originalGetLastFocused
    chrome.runtime.getContexts = originalGetContexts
  }
})
