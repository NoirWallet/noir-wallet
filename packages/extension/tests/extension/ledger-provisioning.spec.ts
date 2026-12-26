import {
  e2eEnabledChainFeatureFlags,
  expect,
  resolveExtensionDir,
  test,
  waitForBackgroundWalletInitialization
} from '../helpers/extension-fixtures'

const PASSWORD = 'ledger-provisioning-password'
const FULL_UNIFIED =
  'u1vu0zkreyef83369fn3dr94zkg2djqlcgtghxf2jmdcdmxp2z4l70dlh6yfdf5v33cteezva2c528syqtmu7uxgzss6fumh3tzjumnqh45z3yewkqplrfdz4f68aahg8x35yknyf7vjh4wy5sn4cc8edkxlef2p4q8ez6e0xuzrmr4rzff54m5t5whyzdgfg2cujtjdjlx2zqu46h7ty'
const UFVK =
  'uview1qggz6nejagvka9wtm9r7xf84kkwy4cc0cgchptr98w0cyz33cj4958q5ulkd32nz2u3s0sp9yhcw7tu2n3nlw9x6ulghyd2zgc857tnzme2zpr3vn24zhtm2rjduv9a5zxlmzz404n7l0k69gmu4tfn2g3vpcn03rhz63e3l92fn8gra37tyly7utvgveswl20vz23pu84rc2nyqess38wvlgr2xzyhgj232ne5qutpe6ql6ghzetdy7pfzcmdzd5gd5dnwk25fwv7nnzmnty7u5ax3nzzgr6pdc905ckpd0s9v2cvn7e03qm7r46e5ngax536ywz7zxjptymm90px0rhvmqtwvttuy6d7degly023lqvskclk6mezyt69dwu6c4tfzrjgq4uuh5xa9m5dclgatykgtrrw268qe5pldfkx73f2kd5yyy2tjpjql92pa6tsk2nh2h88q23nee9z379het4akl6haqmuwf9d0nl0susg4tnxyk'

test.beforeEach(async ({ page, extensionId }) => {
  test.setTimeout(120_000)
  await page.goto(`chrome-extension://${extensionId}/index.html#/hardware/ledger-connect`)
  await waitForBackgroundWalletInitialization(page)
})

test('provisions a Ledger Zcash account into Storage V2 through the real background', async ({
  page
}) => {
  const result = await page.evaluate(
    async ({ ufvk, password }) => {
      const response = await chrome.runtime.sendMessage({
        type: 'PROVISION_LEDGER_HARDWARE',
        credential: {
          schemaVersion: 3,
          vendor: 'ledger',
          firmwareProfile: 'multi-app',
          capabilities: ['zcash'],
          accountExport: {
            protocol: 'ledger-accounts-v1',
            accounts: [
              {
                family: 'zcash',
                accountIndex: 0,
                derivationPath: "m/32'/133'/0'",
                network: 'mainnet',
                ufvk,
                accountHdIndex: 0,
                birthdayHeight: 2_000_000
              }
            ]
          },
          deviceModel: 'nanoX',
          deviceName: 'Ledger Nano X'
        },
        displayName: 'Ledger Test',
        password
      })
      const walletState = await chrome.storage.local.get('wallet_state')
      return { response, walletState: walletState.wallet_state }
    },
    { ufvk: UFVK, password: PASSWORD }
  )

  expect(result.response).toMatchObject({
    success: true,
    result: { status: 'committed', accountIds: [expect.any(String)] }
  })
  expect(result.walletState.state.wallets).toEqual([
    expect.objectContaining({
      name: 'Ledger Test',
      keySource: 'ledger',
      accounts: [
        expect.objectContaining({
          derivationIndex: 0,
          birthdayHeight: 2_000_000,
          addresses: expect.objectContaining({ fullUnified: FULL_UNIFIED })
        })
      ]
    })
  ])
})

const ledgerProfile = process.env.E2E_LEDGER_BUILD_PROFILE
const ledgerTest = ledgerProfile
  ? test.extend({
      extensionDirectory: resolveExtensionDir(ledgerProfile, ['chain.zcash', 'chain.evm'])
    })
  : test

ledgerTest(
  'adds Zcash to an existing Ledger EVM account at the selected birthday height',
  async ({ page }) => {
    test.skip(
      !ledgerProfile && !e2eEnabledChainFeatureFlags.includes('chain.evm'),
      'Requires a build with EVM Ledger accounts enabled'
    )
    const height = 2_000_000
    const result = await page.evaluate(
      async ({ ufvk, password, height }) => {
        const evm = {
          family: 'evm',
          accountIndex: 0,
          derivationPath: "m/44'/60'/0'/0/0",
          publicKey:
            '0x0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8',
          address: '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'
        }
        const zcash = {
          family: 'zcash',
          accountIndex: 0,
          derivationPath: "m/32'/133'/0'",
          network: 'mainnet',
          ufvk,
          accountHdIndex: 0,
          birthdayHeight: height
        }
        const credential = {
          schemaVersion: 3,
          vendor: 'ledger',
          firmwareProfile: 'multi-app',
          capabilities: ['evm'],
          accountExport: { protocol: 'ledger-accounts-v1', accounts: [evm] },
          deviceModel: 'nanoX',
          deviceName: 'Ledger Nano X'
        }
        const initial = await chrome.runtime.sendMessage({
          type: 'PROVISION_LEDGER_HARDWARE',
          credential,
          displayName: 'Ledger Test',
          password
        })
        if (!initial.success) return { initial }
        const expanded = await chrome.runtime.sendMessage({
          type: 'PROVISION_LEDGER_HARDWARE',
          credential: {
            ...credential,
            capabilities: ['zcash', 'evm'],
            accountExport: { ...credential.accountExport, accounts: [evm, zcash] }
          },
          displayName: 'Ledger Test',
          existingKeyDomainId: initial.result.keyDomainId,
          anchorProof: evm
        })
        const walletState = await chrome.storage.local.get('wallet_state')
        return { initial, expanded, walletState: walletState.wallet_state }
      },
      { ufvk: UFVK, password: PASSWORD, height }
    )

    expect(result.initial).toMatchObject({ success: true, result: { status: 'committed' } })
    expect(result.expanded).toMatchObject({
      success: true,
      result: {
        status: 'committed',
        keyDomainId: result.initial.result.keyDomainId,
        accountIds: result.initial.result.accountIds
      }
    })
    const walletId = result.initial.result.keyDomainId
    const accountId = result.initial.result.accountIds[0]
    const scope = { network: 'mainnet', keyDomainId: walletId, accountId }
    let openedIncognitoTab = false
    const onPage = (opened: { url: () => string }) => {
      if (opened.url().includes('/hardware/incognito')) openedIncognitoTab = true
    }
    page.context().on('page', onPage)
    const setup = await page.evaluate(
      async scope =>
        chrome.runtime.sendMessage({
          type: 'COMPLETE_ACCOUNT_INCOGNITO_SETUP',
          scope,
          confirmPrivateSetup: true
        }),
      scope
    )
    page.context().off('page', onPage)
    expect(setup).toMatchObject({ error: expect.any(String) })
    expect(openedIncognitoTab).toBe(false)
    expect(
      page
        .context()
        .pages()
        .some(opened => opened.url().includes('/hardware/incognito'))
    ).toBe(false)
    expect(
      await page.evaluate(
        async scope => chrome.runtime.sendMessage({ type: 'GET_ACCOUNT_INCOGNITO_SETUP', scope }),
        scope
      )
    ).toMatchObject({ success: true, setupCompleted: false })
    expect(result.walletState.state).toMatchObject({
      currentWalletId: walletId,
      currentAccountId: accountId
    })
    expect(result.walletState.state.wallets).toEqual([
      expect.objectContaining({
        id: walletId,
        accounts: [
          expect.objectContaining({
            id: accountId,
            birthdayHeight: height,
            isHidden: false,
            addresses: expect.objectContaining({ fullUnified: FULL_UNIFIED })
          })
        ]
      })
    ])
  }
)
