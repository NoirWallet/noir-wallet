import type { BrowserContext, CDPSession, Frame, Page, Worker } from '@playwright/test'
import { createHash } from 'node:crypto'
import {
  e2eNetworkMode,
  expect,
  selectImportedZcashHistory,
  test
} from '../helpers/extension-fixtures'

const TEST_MNEMONIC_12 = `${'abandon '.repeat(11)}about`
const TEST_DEFAULT_BONSAI_ADDRESS_SHA256 = {
  mainnet: '09871f13735d34ff6bf5618c1f7cb077d1a163b5e5d8c3b284c8dee06813675d',
  testnet: '1dc50a4be671e2232575d57153e3974959081a768b4354ece17f5694c23a2af3'
}

type ExecutionContext = {
  id: number
  auxData?: {
    frameId?: string
    isDefault?: boolean
    type?: string
  }
}

async function findContentScriptContext(
  cdp: CDPSession,
  contexts: Map<number, ExecutionContext>,
  extensionId: string
): Promise<number | null> {
  for (const context of contexts.values()) {
    if (context.auxData?.isDefault !== false) continue
    try {
      const result = await cdp.send('Runtime.evaluate', {
        contextId: context.id,
        expression:
          "typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.id : undefined",
        returnByValue: true
      })
      if (result.result.value === extensionId) return context.id
    } catch {
      // The execution context may have been replaced during navigation.
    }
  }
  return null
}

async function evaluateInContext<T>(
  cdp: CDPSession,
  contextId: number,
  expression: string
): Promise<T> {
  const evaluation = await cdp.send('Runtime.evaluate', {
    contextId,
    expression,
    awaitPromise: true,
    returnByValue: true
  })
  if (evaluation.exceptionDetails) {
    throw new Error(evaluation.exceptionDetails.text)
  }
  return evaluation.result.value as T
}

async function openMaliciousPage(page: Page, extensionId: string) {
  const cdp = await page.context().newCDPSession(page)
  const contexts = new Map<number, ExecutionContext>()
  cdp.on('Runtime.executionContextCreated', event => {
    contexts.set(event.context.id, event.context as ExecutionContext)
  })
  cdp.on('Runtime.executionContextDestroyed', event => {
    contexts.delete(event.executionContextId)
  })
  cdp.on('Runtime.executionContextsCleared', () => {
    contexts.clear()
  })
  await cdp.send('Runtime.enable')

  await page.route('https://security.noir.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Untrusted dApp</title><main>security fixture</main>'
    })
  )
  await page.goto('https://security.noir.test/app')

  let contentScriptContextId: number | null = null
  await expect
    .poll(async () => {
      contentScriptContextId = await findContentScriptContext(cdp, contexts, extensionId)
      return contentScriptContextId
    })
    .not.toBeNull()

  return { cdp, contentScriptContextId: contentScriptContextId as number }
}

async function getExtensionWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
}

async function terminateServiceWorker(context: BrowserContext, page: Page): Promise<void> {
  const worker = await getExtensionWorker(context)
  const cdp = await context.newCDPSession(page)
  try {
    const targets = await cdp.send('Target.getTargets')
    const target = targets.targetInfos.find(
      candidate => candidate.type === 'service_worker' && candidate.url === worker.url()
    )
    if (!target) throw new Error('Extension service worker target is missing')
    await cdp.send('Target.closeTarget', { targetId: target.targetId })
  } finally {
    await cdp.detach()
  }
}

async function importTestWallet(popup: Page): Promise<void> {
  await popup.getByRole('button', { name: 'Import wallet' }).click()
  await popup.getByRole('radio', { name: '12 words' }).click()
  await popup.getByRole('checkbox', { name: 'Zcash' }).check()
  for (const network of await popup.getByRole('checkbox').all()) {
    if ((await network.getAttribute('aria-label')) !== 'Zcash') await network.uncheck()
  }
  await popup.getByRole('button', { name: 'Continue' }).click()
  await popup.locator('input[type="text"]').first().fill(TEST_MNEMONIC_12)
  const mnemonicContinue = popup.getByRole('button', { name: 'Continue' })
  await expect(mnemonicContinue).toBeEnabled({ timeout: 30_000 })
  await mnemonicContinue.click({ timeout: 30_000 })
  await selectImportedZcashHistory(popup, { birthdayHeight: 3_000_000 })
  await popup.getByPlaceholder('8–64 characters').fill('approval-replay-password')
  await popup.getByPlaceholder('Confirm password').fill('approval-replay-password')
  await popup.getByRole('checkbox').check()
  await popup.getByRole('button', { name: 'Import Wallet' }).click()
  await expect(popup.getByRole('heading', { name: 'Congratulations!' })).toBeVisible({
    timeout: 60_000
  })
  await popup.getByRole('button', { name: 'Got it' }).click()
}

async function openZcashDapp(popup: Page, extensionId: string) {
  const context = popup.context()
  const dapp = await context.newPage()
  await openMaliciousPage(dapp, extensionId)
  await waitForZcashProvider(dapp.mainFrame())
  const request = (method: string, params?: unknown[]) =>
    dapp.evaluate(
      async payload => {
        const provider = Reflect.get(window, 'noirwallet').zcash
        try {
          const result: unknown = await provider.request(payload)
          return { result }
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      },
      params ? { method, params } : { method }
    )
  const approve = () => context.waitForEvent('page', page => page !== popup && page !== dapp)
  const connect = async () => {
    const connectWindow = approve()
    const connecting = request('zcash_requestAccounts')
    await (await connectWindow).getByRole('button', { name: 'Connect', exact: true }).click()
    expect(await connecting).toHaveProperty('result')
  }
  return { dapp, request, approve, connect }
}

test('binds offline Bonsai signatures to the approved Zcash identity without changing transparent signing', async ({
  context,
  extensionId,
  popup
}) => {
  test.setTimeout(120_000)
  await importTestWallet(popup)
  const { request, approve, connect } = await openZcashDapp(popup, extensionId)
  await connect()
  await context.setOffline(true)
  const message = 'Noir Wallet\nSignature test 🔐'
  const method = 'zcash_signBonsaiMessage'
  const rejectionWindow = approve()
  const rejected = request(method, [message])
  await (await rejectionWindow).getByRole('button', { name: 'Reject', exact: true }).click()
  expect((await rejected).error).toMatch(/rejected/i)

  const sign = async (action: 'zcash_signMessage' | 'zcash_signBonsaiMessage') => {
    const approvalWindow = approve()
    const signing = request(action, [message])
    const review = await approvalWindow
    await expect(review.getByText(message, { exact: true })).toBeVisible()
    let approvedAddress: string | undefined
    if (action === method) {
      await expect(review.getByText('Quantum-Safe', { exact: true })).toBeVisible()
      const network = e2eNetworkMode === 'mainnet' ? 'Zcash Mainnet' : 'Zcash Testnet'
      await expect(review.getByText(network, { exact: true })).toBeVisible()
      const address = review.getByText(/^tu(?:test)?1[a-z0-9]+$/)
      await expect(address).toBeVisible()
      approvedAddress = await address.innerText()
      expect(createHash('sha256').update(approvedAddress).digest('hex')).toBe(
        TEST_DEFAULT_BONSAI_ADDRESS_SHA256[e2eNetworkMode]
      )
    }
    await review.getByRole('button', { name: 'Sign message', exact: true }).click()
    const response = await signing
    expect(response.error).toBeUndefined()
    const signed = response.result as Record<string, string>
    if (approvedAddress) expect(signed.address === approvedAddress).toBe(true)
    return signed
  }

  const bonsai = await sign(method)
  const transferWindow = approve()
  const transfer = request('zcash_sendTransaction', [{ to: bonsai.address, amount: '0.001' }])
  const review = await transferWindow
  await expect(review.getByText('Shield', { exact: true })).toBeVisible()
  await review.getByRole('button', { name: 'Reject', exact: true }).click()
  expect((await transfer).error).toMatch(/rejected/i)
  expect(bonsai.signingMode).toBe('bonsai')
  expect(bonsai.algorithm).toBe('bonsai')
  expect(bonsai.signatureEncoding).toBe('base64')
  expect(bonsai.network).toBe(e2eNetworkMode)
  expect(/^[0-9a-f]{80}$/i.test(bonsai.pubkey)).toBe(true)
  expect(/^[A-Za-z0-9+/]{10416}$/.test(bonsai.signature)).toBe(true)
  expect('originAddress' in bonsai).toBe(false)

  const identity = (await request('zcash_getPublicKey')).result as Record<string, string>
  const transparent = await sign('zcash_signMessage')
  expect(transparent.signingMode).toBe('current')
  expect(transparent.address === identity.address).toBe(true)
  expect(transparent.pubkey === identity.pubkey).toBe(true)
  expect(/^[0-9a-f]{130}$/i.test(transparent.signature)).toBe(true)
})

test('blocks shielding without confirmed transparent funds', async ({
  context,
  extensionId,
  popup
}) => {
  await importTestWallet(popup)
  const { request, approve, connect } = await openZcashDapp(popup, extensionId)
  await connect()
  await context.setOffline(true)
  const approval = approve()
  const shielding = request('zcash_shieldFunds')
  const review = await approval
  await expect(review.getByText(/At least 0\.001 ZEC of confirmed transparent funds/)).toBeVisible()
  await expect(review.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled()
  await review.getByRole('button', { name: 'Reject', exact: true }).click()
  expect((await shielding).error).toMatch(/rejected/i)
})

test('exports the account viewing key only after password verification or a fresh site approval', async ({
  extensionId,
  popup
}) => {
  test.setTimeout(120_000)
  await expect(popup.getByRole('button', { name: 'Import wallet' })).toBeVisible({
    timeout: 35_000
  })
  await importTestWallet(popup)
  const { walletId, accountId, transparent } = await popup.evaluate(async () => {
    const stored = (await chrome.storage.local.get('wallet_state')).wallet_state
    const walletState = typeof stored === 'string' ? JSON.parse(stored) : stored
    const wallet = walletState.state.wallets.find(
      (item: { id: string }) => item.id === walletState.state.currentWalletId
    )
    const account = wallet.accounts.find(
      (item: { id: string }) => item.id === walletState.state.currentAccountId
    )
    return {
      transparent: account.addresses.transparent,
      walletId: walletState?.state?.currentWalletId,
      accountId: walletState?.state?.currentAccountId
    }
  })
  expect(walletId).toEqual(expect.any(String))
  expect(accountId).toEqual(expect.any(String))
  const exportFromWallet = (accountId: string, password: string) =>
    popup.evaluate(
      data => chrome.runtime.sendMessage({ type: 'EXPORT_ZCASH_VIEWING_KEY', ...data }),
      { walletId, accountId, password }
    )
  expect(await exportFromWallet(accountId, 'incorrect-test-password')).toEqual({
    error: 'Incorrect password'
  })
  const prefix = e2eNetworkMode === 'testnet' ? 'uviewtest1' : 'uview1'
  const { result: exported } = await exportFromWallet(accountId, 'approval-replay-password')
  const isViewingKey = (value: unknown) =>
    typeof value === 'string' && new RegExp(`^${prefix}[a-z0-9]+$`).test(value)
  expect(isViewingKey(exported)).toBe(true)

  const { dapp, request, approve, connect } = await openZcashDapp(popup, extensionId)
  const method = 'zcash_exportViewingKey'
  expect(await request(method)).toMatchObject({ error: expect.stringMatching(/not authorized/i) })

  await connect()

  expect(await request('zcash_getPublicKey')).toEqual({
    result: {
      pubkey: expect.stringMatching(/^04[0-9a-f]{128}$/),
      address: transparent,
      signingMode: 'current'
    }
  })

  const approvalWindow = approve()
  const sharing = request(method)
  const review = await approvalWindow
  const share = review.getByRole('button', { name: 'Share viewing key', exact: true })
  const confirmation = review.getByRole('dialog', { name: 'Share your viewing key?' })
  const consent = confirmation.getByRole('checkbox', { name: 'I understand the privacy risk.' })
  const confirmShare = confirmation.getByRole('button', { name: 'Share viewing key', exact: true })
  await share.click()
  await expect(confirmShare).toBeDisabled()
  await consent.check()
  await expect(confirmShare).toBeEnabled()
  await confirmation.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(confirmation).toBeHidden()
  await share.click()
  await expect(consent).not.toBeChecked()
  await expect(confirmShare).toBeDisabled()
  await consent.check()
  await confirmShare.click()
  expect((await sharing).result === exported).toBe(true)

  const rejectionWindow = approve()
  const rejected = request(method)
  await (await rejectionWindow).getByRole('button', { name: 'Reject', exact: true }).click()
  expect(await rejected).toEqual({ error: expect.stringMatching(/rejected/i) })

  const abandonedWindow = approve()
  const abandoned = request(method).catch(() => null)
  const abandonedApproval = await abandonedWindow
  await expect(abandonedApproval.getByRole('button', { name: 'Share viewing key' })).toBeVisible()
  const closed = abandonedApproval.waitForEvent('close')
  await dapp.goto('https://security.noir.test/other')
  await closed
  expect((await abandoned)?.result === exported).toBe(false)

  await waitForZcashProvider(dapp.mainFrame())
  const revocationWindow = approve()
  const revoked = request(method)
  const revocationApproval = await revocationWindow
  await expect(revocationApproval.getByRole('button', { name: 'Share viewing key' })).toBeVisible()
  expect(await request('zcash_disconnect')).toEqual({ result: true })
  expect(await revoked).toHaveProperty('error')
  expect(await request(method)).toMatchObject({ error: expect.stringMatching(/not authorized/i) })

  const secondAccount = await popup.evaluate(
    id =>
      chrome.runtime.sendMessage({
        type: 'ADD_ACCOUNT',
        walletId: id,
        accountName: 'Second Zcash account',
        birthdayHeight: 3_000_000,
        expectedDerivationIndex: 1
      }),
    walletId
  )
  expect(secondAccount).toMatchObject({ success: true, accountId: expect.any(String) })
  const { result: secondKey } = await exportFromWallet(
    secondAccount.accountId,
    'approval-replay-password'
  )
  expect(isViewingKey(secondKey) && secondKey !== exported).toBe(true)
})

test('keeps the EVM and Bitcoin providers absent in the Zcash regression build', async ({
  context
}) => {
  await context.route('https://provider-gate.noir.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Provider gate</title><main>provider gate fixture</main>'
    })
  )
  const page = await context.newPage()
  await page.goto('https://provider-gate.noir.test/app')
  await page.waitForFunction(() => 'noirwallet' in window)

  const result = await page.evaluate(() => {
    const announcements: unknown[] = []
    window.addEventListener('eip6963:announceProvider', event => {
      announcements.push((event as CustomEvent).detail)
    })
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    const target = window as typeof window & {
      noirwallet?: {
        zcash?: { request?: unknown }
        ethereum?: unknown
        bitcoin?: unknown
      }
      ethereum?: unknown
    }
    return {
      zcashRequestType: typeof target.noirwallet?.zcash?.request,
      hasNoirEthereum: target.noirwallet?.ethereum !== undefined,
      hasNoirBitcoin: target.noirwallet?.bitcoin !== undefined,
      hasDefaultEthereum: target.ethereum !== undefined,
      announcementCount: announcements.length
    }
  })

  expect(result).toEqual({
    zcashRequestType: 'function',
    hasNoirEthereum: false,
    hasNoirBitcoin: false,
    hasDefaultEthereum: false,
    announcementCount: 0
  })
  await page.close()
})

async function appendDAppFrame(page: Page, url: string): Promise<Frame> {
  const navigation = page.waitForEvent('framenavigated', frame => frame.url() === url)
  await page.evaluate(src => {
    const iframe = document.createElement('iframe')
    iframe.src = src
    document.body.append(iframe)
  }, url)
  return navigation
}

async function waitForZcashProvider(frame: Frame): Promise<void> {
  await frame.waitForFunction(
    () => typeof Reflect.get(window, 'noirwallet')?.zcash?.request === 'function'
  )
}

async function readFrameAccounts(frame: Frame): Promise<unknown> {
  await waitForZcashProvider(frame)
  return frame.evaluate(() =>
    Reflect.get(window, 'noirwallet').zcash.request({ method: 'zcash_getAccounts' })
  )
}

test('cancels detached iframe approvals and restores grants only for the same origin pair', async ({
  context,
  popup
}) => {
  test.setTimeout(120_000)
  await importTestWallet(popup)
  const childUrl = 'http://localhost:5006/cross'
  await context.route(/^http:\/\/localhost:500[5-7]\//, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Frame fixture</title>' })
  )
  const page = await context.newPage()
  await page.goto('http://localhost:5005/host')
  const host = page.mainFrame()
  const same = await appendDAppFrame(page, 'http://localhost:5005/same')
  const cross = await appendDAppFrame(page, childUrl)
  const requestAccounts = (frame: Frame) =>
    frame.evaluate(() =>
      Reflect.get(window, 'noirwallet').zcash.request({ method: 'zcash_requestAccounts' })
    )
  const connect = async (frame: Frame) => {
    expect(await readFrameAccounts(frame)).toBeNull()
    const approval = context.waitForEvent('page')
    await Promise.all([
      approval.then(review => review.getByRole('button', { name: 'Connect', exact: true }).click()),
      requestAccounts(frame)
    ])
  }
  await connect(host)
  const granted = await readFrameAccounts(host)
  expect(granted).toMatchObject({ accounts: [expect.any(Object)] })
  expect(await readFrameAccounts(same)).toEqual(granted)
  await connect(cross)
  const connected = await readFrameAccounts(cross)
  expect(connected).toMatchObject({ accounts: [expect.any(Object)] })
  await (await cross.frameElement()).evaluate(element => element.remove())
  const restored = await appendDAppFrame(page, childUrl)
  expect(await readFrameAccounts(restored)).toEqual(connected)
  const standalone = await context.newPage()
  await standalone.goto(childUrl)
  expect(await readFrameAccounts(standalone.mainFrame())).toBeNull()

  const secondHost = await context.newPage()
  await secondHost.goto('http://localhost:5007/host')
  const unapproved = await appendDAppFrame(secondHost, childUrl)
  expect(await readFrameAccounts(unapproved)).toBeNull()
  const approval = context.waitForEvent('page')
  const pending = requestAccounts(unapproved).then(
    () => true,
    () => false
  )
  const review = await approval
  await expect(review.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
  const closed = review.waitForEvent('close', { timeout: 10_000 })
  await (await unapproved.frameElement()).evaluate(element => element.remove())
  await closed
  expect(await pending).toBe(false)
  const replacement = await appendDAppFrame(secondHost, childUrl)
  expect(await readFrameAccounts(replacement)).toBeNull()

  const frames = [host, same, restored, standalone.mainFrame(), replacement]
  for (const frame of frames) {
    await frame.evaluate(() => {
      const events: boolean[] = []
      Object.assign(window, { __accountEvents: events })
      Reflect.get(window, 'noirwallet').zcash.on('accountsChanged', (value: unknown) => {
        events.push(value === null)
      })
    })
  }
  await terminateServiceWorker(context, popup)
  expect(await readFrameAccounts(restored)).toEqual(connected)
  await restored.evaluate(() => Reflect.get(window, 'noirwallet').zcash.disconnect())
  expect(await readFrameAccounts(restored)).toBeNull()
  expect(await readFrameAccounts(host)).toEqual(granted)
  await expect
    .poll(() =>
      Promise.all(frames.map(frame => frame.evaluate(() => Reflect.get(window, '__accountEvents'))))
    )
    .toEqual([[], [], [true], [], []])
})

test('enforces trusted Storage, dApp origin, and Background-only Worker routing', async ({
  context,
  extensionId,
  popup
}) => {
  // Recreating the Worker reloads Zcash WASM, which can exceed the default poll time under parallel suites.
  await expect
    .poll(
      () =>
        popup.evaluate(() =>
          chrome.runtime.sendMessage({
            type: 'WORKER_RPC',
            method: 'worker.recreate',
            payload: {}
          })
        ),
      { timeout: 30_000 }
    )
    .toEqual({ result: true })

  await expect
    .poll(() =>
      popup.evaluate(() =>
        chrome.runtime.sendMessage({
          type: 'KEYRING_WORKER_RPC',
          method: 'worker.recreate',
          payload: {}
        })
      )
    )
    .toEqual({ error: 'Unauthorized Worker RPC sender' })

  await expect
    .poll(() =>
      popup.evaluate(() =>
        chrome.runtime.sendMessage({
          type: 'WORKER_RPC',
          method: 'multichain.unknown',
          payload: {}
        })
      )
    )
    .toEqual({ error: 'Unsupported Multichain Worker RPC method' })

  for (const operation of ['account.derive-public', 'signing.prepare']) {
    await expect(
      popup.evaluate(
        currentOperation =>
          chrome.runtime.sendMessage({
            type: 'WORKER_RPC',
            method: 'multichain.execute',
            payload: {
              command: {
                protocolVersion: 2,
                commandId: `keyring-command:release-gate:${currentOperation}`,
                engine: 'multichain',
                operation: currentOperation,
                binding: {
                  kind: 'credential',
                  keyDomainId: 'key-domain:release-gate',
                  credentialGenerationId: 'credential-generation:release-gate',
                  globalUnlockEpoch: 'global-unlock:release-gate'
                },
                deadlineAt: Date.now() + 60_000,
                payload: {}
              }
            }
          }),
        operation
      )
    ).resolves.toEqual({ error: 'Multichain capability is Background-only' })
  }

  await expect(
    popup.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'WORKER_RPC',
        method: 'multichain.restart',
        payload: {}
      })
    )
  ).resolves.toEqual({ error: 'Unsupported Multichain Worker RPC method' })

  const maliciousPage = await context.newPage()
  const { cdp, contentScriptContextId } = await openMaliciousPage(maliciousPage, extensionId)

  const validDAppResponse = await evaluateInContext<Record<string, unknown>>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-valid-request',
      chainId: 'zcash',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(validDAppResponse?.error).not.toBe('Unauthorized dApp request sender')
  expect(validDAppResponse?.error).not.toBe('Invalid dApp request')
  expect(validDAppResponse.requestId).toBe('security-valid-request')

  const enabled = process.env.ENABLED_CHAIN_FEATURE_FLAGS?.split(',')
  for (const [chainId, method] of [
    ['evm', 'eth_chainId'],
    ['bitcoin', 'getAccounts']
  ]) {
    if (enabled?.includes(`chain.${chainId}`)) continue
    const requestId = `disabled-${chainId}`
    const message = { type: 'DAPP_REQUEST', requestId, chainId, request: { method } }
    const response = await evaluateInContext(
      cdp,
      contentScriptContextId,
      `chrome.runtime.sendMessage(${JSON.stringify(message)})`
    )
    expect(response).toMatchObject({ requestId, error: { code: 4200 } })
  }

  const forgedOriginResponse = await evaluateInContext<{ error?: string }>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-forged-origin',
      chainId: 'zcash',
      origin: 'https://forged.example',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(forgedOriginResponse).toEqual({
    requestId: 'security-forged-origin',
    error: 'Invalid dApp request'
  })

  const rawWorkerResponse = await evaluateInContext<{ error?: string }>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'WORKER_RPC',
      method: 'worker.recreate',
      payload: {}
    })`
  )
  expect(rawWorkerResponse).toEqual({ error: 'Unauthorized Worker RPC sender' })

  const forgedManagementResponse = await evaluateInContext<unknown>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({ type: 'WALLET_LOCKED' })`
  )
  expect(forgedManagementResponse).toBeUndefined()

  const forgedApprovalResponse = await evaluateInContext<unknown>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_APPROVAL_RESULT',
      requestId: 'forged-request',
      success: true
    })`
  )
  expect(forgedApprovalResponse).toBeUndefined()

  const storageAccess = await evaluateInContext<{
    local: { value?: unknown; error?: string; available?: boolean }
    session: { value?: unknown; error?: string; available?: boolean }
  }>(
    cdp,
    contentScriptContextId,
    `(async () => {
      const read = async area => {
        if (!chrome.storage || !chrome.storage[area]) return { available: false }
        try {
          return { value: await chrome.storage[area].get(null) }
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      }
      return {
        local: await read('local'),
        session: await read('session')
      }
    })()`
  )
  expect(storageAccess.local.value).toBeUndefined()
  expect(storageAccess.session.value).toBeUndefined()
  expect(storageAccess.local.available === false || storageAccess.local.error).toBeTruthy()
  expect(storageAccess.session.available === false || storageAccess.session.error).toBeTruthy()

  await cdp.detach()
  await maliciousPage.close()
})

test('fails closed for unbound persisted dApp permissions after Background reconstruction', async ({
  context,
  extensionId,
  popup
}) => {
  test.setTimeout(120_000)
  await importTestWallet(popup)
  const active = await popup.evaluate(async () => {
    const stored = (await chrome.storage.local.get('wallet_state')).wallet_state
    const walletState = typeof stored === 'string' ? JSON.parse(stored) : stored
    return {
      walletId: walletState?.state?.currentWalletId,
      accountId: walletState?.state?.currentAccountId
    }
  })
  expect(active).toEqual({ walletId: expect.any(String), accountId: expect.any(String) })

  const origin = 'https://security.noir.test'
  const persistedConnection = {
    id: 'dapp-security-persisted',
    name: 'Security fixture',
    host: 'security.noir.test',
    origin,
    favicon: '',
    connectedAt: 1_700_000_000_000,
    lastActiveAt: 1_700_000_000_000
  }
  const dappPage = await context.newPage()
  const { cdp, contentScriptContextId } = await openMaliciousPage(dappPage, extensionId)

  await popup.evaluate(
    connection => chrome.storage.local.set({ connectedDApps: [connection] }),
    persistedConnection
  )
  await terminateServiceWorker(context, popup)
  const denied = await evaluateInContext<Record<string, unknown>>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-unbound-permission',
      chainId: 'zcash',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(denied).toEqual({ requestId: 'security-unbound-permission', result: null })

  await popup.evaluate(
    ({ connection, binding }) =>
      chrome.storage.local.set({
        connectedDApps: [
          {
            ...connection,
            boundWalletId: binding.walletId,
            boundAccountId: binding.accountId
          }
        ]
      }),
    { connection: persistedConnection, binding: active }
  )
  await terminateServiceWorker(context, popup)
  const legacy = await evaluateInContext<Record<string, unknown>>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-legacy-permission',
      chainId: 'zcash',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(legacy).toMatchObject({
    requestId: 'security-legacy-permission',
    result: {
      transparent: expect.stringMatching(/^t/),
      shielded: expect.stringMatching(/^u/),
      accounts: [expect.any(Object)]
    }
  })

  await popup.evaluate(
    ({ connection, binding }) =>
      chrome.storage.local.set({
        connectedDApps: [
          {
            ...connection,
            boundWalletId: binding.walletId,
            boundAccountId: binding.accountId
          },
          {
            ...connection,
            id: 'dapp-security-corrupt',
            origin: 'https://corrupt.noir.test',
            host: 'another-host.noir.test',
            boundWalletId: binding.walletId,
            boundAccountId: binding.accountId
          }
        ]
      }),
    { connection: persistedConnection, binding: active }
  )
  await terminateServiceWorker(context, popup)
  const isolated = await evaluateInContext<Record<string, unknown>>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-isolated-permission',
      chainId: 'zcash',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(isolated).toMatchObject({
    requestId: 'security-isolated-permission',
    result: { accounts: [expect.any(Object)] }
  })

  await popup.evaluate(
    ({ connection, binding }) => {
      const valid = {
        ...connection,
        boundWalletId: binding.walletId,
        boundAccountId: binding.accountId
      }
      return chrome.storage.local.set({
        connectedDApps: [valid, { ...valid, id: 'dapp-security-duplicate' }]
      })
    },
    { connection: persistedConnection, binding: active }
  )
  await terminateServiceWorker(context, popup)
  const duplicate = await evaluateInContext<Record<string, unknown>>(
    cdp,
    contentScriptContextId,
    `chrome.runtime.sendMessage({
      type: 'DAPP_REQUEST',
      requestId: 'security-duplicate-permission',
      chainId: 'zcash',
      request: { method: 'zcash_getAccounts' }
    })`
  )
  expect(duplicate).toEqual({ requestId: 'security-duplicate-permission', result: null })

  await popup.evaluate(() => chrome.storage.local.remove('connectedDApps'))
  await cdp.detach()
  await dappPage.close()
})
