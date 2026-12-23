import { chromium, expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitForBackgroundWalletInitialization } from '../helpers/background-initialization'

const extensionPackageDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
)
const productionExtensionDirectory = path.join(extensionPackageDirectory, 'dist')
test('installs the production dist without test-only extension surfaces', async () => {
  test.setTimeout(90_000)
  const manifest = JSON.parse(
    readFileSync(path.join(productionExtensionDirectory, 'manifest.json'), 'utf8')
  ) as { name?: unknown; short_name?: unknown; manifest_version?: unknown }
  expect(manifest).toMatchObject({
    name: 'Noir Wallet: Zcash & Multichain Crypto Privacy Wallet',
    short_name: 'Noir Wallet',
    manifest_version: 3
  })
  expect(existsSync(path.join(productionExtensionDirectory, 'e2e-build-profile.json'))).toBe(false)
  expect(existsSync(path.join(productionExtensionDirectory, 'tests'))).toBe(false)

  const profileDirectory = await mkdtemp(path.join(tmpdir(), 'noir-production-dist-'))
  const context = await chromium.launchPersistentContext(profileDirectory, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${productionExtensionDirectory}`,
      `--load-extension=${productionExtensionDirectory}`
    ]
  })
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const extensionId = new URL(worker.url()).host
    await context.route('https://provider-install.example/**', route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Provider install</title>
          <iframe src="https://embedded-provider.example/direct"></iframe>
          <iframe sandbox="allow-scripts" src="https://embedded-provider.example/opaque"></iframe>`
      })
    )
    await context.route('https://embedded-provider.example/**', route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><script>
          window.dispatchEvent(new Event('eip6963:requestProvider'))
          window.discoveredAtStart = window.earlyNoir
        </script>${route.request().url().endsWith('/direct') ? '<iframe src="/nested"></iframe>' : ''}`
      })
    )
    const dapp = await context.newPage()
    await dapp.addInitScript(() => {
      const events: string[] = []
      Object.assign(window, { __providerDiscoveryEvents: events })
      window.addEventListener('eip6963:announceProvider', (event: Event) => {
        const { info, provider } = (event as CustomEvent).detail
        if (info?.name !== 'Noir Wallet') return
        events.push('announce')
        Object.assign(window, { earlyNoir: provider })
      })
      window.addEventListener('eip6963:requestProvider', () => events.push('request'))
    })
    await dapp.goto('https://provider-install.example/')
    await expect
      .poll(() =>
        dapp.evaluate(() => {
          const target = window as Window & {
            __providerDiscoveryEvents?: string[]
            noirwallet?: { ethereum?: unknown }
          }
          return {
            firstEvent: target.__providerDiscoveryEvents?.[0],
            providerReady: Boolean(target.noirwallet?.ethereum)
          }
        })
      )
      .toEqual({ firstEvent: 'announce', providerReady: true })

    const embedded = (path: string) => {
      const frame = dapp.frame({ url: `https://embedded-provider.example/${path}` })
      if (!frame) throw new Error(`Missing iframe: ${path}`)
      return frame
    }
    const widget = embedded('direct')
    await widget.waitForFunction(() => Boolean(Reflect.get(window, 'noirwallet')?.ethereum))
    expect(
      await widget.evaluate(async () => {
        const provider = Reflect.get(window, 'discoveredAtStart')
        return {
          attached: provider === Reflect.get(window, 'noirwallet').ethereum,
          chain: await provider.request({ method: 'eth_chainId' }),
          accounts: await provider.request({ method: 'eth_accounts' })
        }
      })
    ).toEqual({
      attached: true,
      chain: expect.stringMatching(/^0x[0-9a-f]+$/),
      accounts: []
    })
    const opaque = embedded('opaque')
    expect(await opaque.evaluate(() => window.origin)).toBe('null')
    for (const denied of [embedded('nested'), opaque]) {
      expect(
        await denied.evaluate(() => {
          window.dispatchEvent(new Event('eip6963:requestProvider'))
          return 'earlyNoir' in window || 'ethereum' in window || 'noirwallet' in window
        }),
        denied.url()
      ).toBe(false)
    }

    const popup = await context.newPage()
    await popup.goto(`chrome-extension://${extensionId}/index.html`)
    await waitForBackgroundWalletInitialization(popup)

    await expect(
      popup.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_NETWORK_MODE' }))
    ).resolves.toEqual({
      result: { networkMode: 'mainnet', restartRequired: false }
    })
    await expect(
      popup.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'SWITCH_NETWORK_MODE', networkMode: 'testnet' })
      )
    ).resolves.toEqual({ error: 'Unlock the wallet before switching networks' })
  } finally {
    await context.close()
    await rm(profileDirectory, { recursive: true, force: true })
  }
})
