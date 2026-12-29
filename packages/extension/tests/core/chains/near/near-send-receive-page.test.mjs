import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createInitialProductChainRegistry } from '../../../../src/core/chains/registry/index.ts'
import { getIncognito } from '../../../../src/services/account/account-networks-client.ts'
import {
  incognitoPresentation,
  receivingAddresses
} from '../../../../src/services/account/account-network-presentation.ts'
import {
  NEAR_PRIVATE_SEND_TOGGLE_MESSAGE,
  guardNearPublicPrepare,
  isNearPrivateSendAsset,
  readNearSendAccount,
  selectNearSendCatalogAccount
} from '../../../../src/services/send/near-send-policy.ts'

const now = Date.parse('2026-11-23T06:00:00.000Z')
const main = 'alice.near'
const implicitMain = '11'.repeat(32)
const pea = 'cd'.repeat(32)
const recipient = 'bob.near'
const amountRaw = '1000'

function account() {
  return readNearSendAccount({
    accountIndex: 4,
    walletKind: 'software',
    mainAccountId: main,
    persistedPeaAccountId: pea
  })
}

describe('NEAR send and receive page decisions', () => {
  it('offers Send privately for every direct NEAR mainnet asset', () => {
    const eligible = (assetId, kind, reference) =>
      isNearPrivateSendAsset({
        id: assetId,
        chainId: 'near:mainnet',
        kind,
        reference
      })
    assert.equal(eligible('near:mainnet/slip44:397', 'native', '397'), true)
    assert.equal(eligible('near:mainnet/nep141:wrap.near', 'token', 'wrap.near'), true)
    assert.equal(
      eligible('near:mainnet/nep141:usdt.tether-token.near', 'token', 'usdt.tether-token.near'),
      true
    )
    assert.equal(eligible('near:mainnet/nep141:eth.omft.near', 'token', 'eth.omft.near'), false)
    assert.equal(eligible('near:mainnet/nep141:bnb.omdep.near', 'token', 'bnb.omdep.near'), false)
    assert.equal(
      isNearPrivateSendAsset({
        id: 'near:mainnet/nep141:eth.omft.near',
        chainId: 'near:mainnet',
        kind: 'token',
        reference: 'eth.omft.near',
        catalogProtocolAssetId: '1cs_v1:near:nep141:eth.omft.near'
      }),
      true
    )
    assert.equal(
      isNearPrivateSendAsset(
        {
          id: 'near:mainnet/nep141:bnb.omdep.near',
          chainId: 'near:mainnet',
          kind: 'token',
          reference: 'bnb.omdep.near'
        },
        ['1cs_v1:near:nep141:bnb.omdep.near']
      ),
      true
    )
    assert.equal(
      isNearPrivateSendAsset({
        id: 'near:testnet/slip44:397',
        chainId: 'near:testnet',
        kind: 'native',
        reference: '397'
      }),
      false
    )
    assert.equal(
      isNearPrivateSendAsset({
        id: 'near:testnet/nep141:usdt.tether-token.near',
        chainId: 'near:testnet',
        kind: 'token',
        reference: 'usdt.tether-token.near'
      }),
      false
    )
    assert.equal(
      isNearPrivateSendAsset({
        id: 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        chainId: 'eip155:1',
        kind: 'token',
        reference: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
      }),
      false
    )
  })

  it('keeps named and implicit Public receive addresses distinct from the confirmed PEA', () => {
    const chain = createInitialProductChainRegistry('mainnet').resolve('near:mainnet')
    for (const value of [main, implicitMain]) {
      const network = {
        chain,
        addresses: [{ value, scheme: 'near', preferredForReceive: true }],
        privateExecutionAddress: pea
      }
      const view = { accountIndex: 0, walletSource: { kind: 'software' }, networks: [network] }
      assert.equal(receivingAddresses(network).addresses[0].value, value)
      assert.deepEqual(
        receivingAddresses({
          ...network,
          addresses: [
            { value: main, scheme: 'near', preferredForReceive: value === main },
            { value: implicitMain, scheme: 'near', preferredForReceive: value === implicitMain }
          ]
        }).addresses.map(address => address.value),
        [value]
      )
      const incognito = getIncognito(view, 'mainnet')
      assert.equal(incognitoPresentation(incognito, 'available').showAddresses, false)
      assert.equal(incognitoPresentation(incognito, 'complete').showAddresses, true)
      assert.equal(incognito.networks[0].privateExecutionAddress, pea)
      for (const privateExecutionAddress of [
        undefined,
        null,
        pea.toUpperCase(),
        'not-a-pea',
        value
      ]) {
        const invalid = getIncognito(
          { ...view, networks: [{ ...network, privateExecutionAddress }] },
          'mainnet'
        )
        assert.equal(incognitoPresentation(invalid, 'complete').showAddresses, false)
      }
      const device = getIncognito(
        {
          ...view,
          walletSource: { kind: 'hardware', hardware: { vendor: 'ledger', capabilities: ['near'] } }
        },
        'mainnet'
      )
      assert.equal(incognitoPresentation(device, 'complete').showAddresses, true)
    }
  })

  it('keeps a public send to this account PEA stopped while the route cannot fund it', () => {
    const resolved = account()
    assert.ok(resolved)
    const blocked = guardNearPublicPrepare({
      recipient: pea,
      amountRaw,
      chainId: 'near:mainnet',
      assetId: 'near:mainnet/slip44:397',
      accountStatus: 'ready',
      account: resolved,
      now
    })
    assert.equal(blocked, NEAR_PRIVATE_SEND_TOGGLE_MESSAGE)
    assert.equal(
      guardNearPublicPrepare({
        recipient,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now
      }),
      null
    )
    const failed = guardNearPublicPrepare({
      recipient: pea,
      amountRaw,
      chainId: 'near:testnet',
      assetId: 'near:mainnet/slip44:397',
      accountStatus: 'ready',
      account: resolved,
      now
    })
    assert.equal(failed, 'Private NEAR sends are available on NEAR mainnet.')
    assert.equal(
      guardNearPublicPrepare({
        recipient: pea,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'loading',
        account: null,
        now
      }),
      'Loading account...'
    )
    assert.equal(
      guardNearPublicPrepare({
        recipient: recipient,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'loading',
        account: null,
        now
      }),
      null
    )
  })

  it('blocks a public send to another local incognito account and keeps an external implicit account public', () => {
    const resolved = account()
    assert.ok(resolved)
    const otherPea = 'ee'.repeat(32)
    const externalImplicit = 'aa'.repeat(32)
    assert.equal(
      guardNearPublicPrepare({
        recipient: otherPea,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now,
        localIncognito: true
      }),
      NEAR_PRIVATE_SEND_TOGGLE_MESSAGE
    )
    assert.equal(
      guardNearPublicPrepare({
        recipient: otherPea,
        amountRaw,
        chainId: 'near:testnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now,
        localIncognito: true
      }),
      'Private NEAR sends are available on NEAR mainnet.'
    )
    assert.equal(
      guardNearPublicPrepare({
        recipient: otherPea,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/nep141:token.near',
        accountStatus: 'ready',
        account: resolved,
        now,
        localIncognito: true
      }),
      'Private NEAR sends use wNEAR.'
    )
    assert.equal(
      guardNearPublicPrepare({
        recipient: externalImplicit,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now,
        localIncognito: false
      }),
      null
    )
  })

  it('uses the catalog active account when the popup pointer is empty', () => {
    const ownPea = 'cd'.repeat(32)
    const externalImplicit = 'aa'.repeat(32)
    const active = catalogAccount({
      walletId: 'wallet-native',
      accountId: 'account-native',
      active: true,
      mainAccountId: main,
      privateExecutionAddress: ownPea
    })
    const other = catalogAccount({
      walletId: 'wallet-other',
      accountId: 'account-other',
      active: false,
      mainAccountId: 'bob.near'
    })
    const resolved = selectNearSendCatalogAccount({
      accounts: [other, active],
      walletId: null,
      accountId: null,
      chainId: 'near:mainnet'
    })
    assert.ok(resolved)
    assert.equal(resolved.mainAccountId, main)
    assert.equal(resolved.keySource, 'imported')
    assert.equal(
      guardNearPublicPrepare({
        recipient: externalImplicit,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now,
        localIncognito: false
      }),
      null
    )
    assert.equal(
      guardNearPublicPrepare({
        recipient: ownPea,
        amountRaw,
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        accountStatus: 'ready',
        account: resolved,
        now
      }),
      NEAR_PRIVATE_SEND_TOGGLE_MESSAGE
    )
    assert.equal(
      selectNearSendCatalogAccount({
        accounts: [other, active],
        walletId: 'wallet-other',
        accountId: 'account-other',
        chainId: 'near:mainnet'
      })?.mainAccountId,
      'bob.near'
    )
    assert.equal(
      selectNearSendCatalogAccount({
        accounts: [],
        walletId: null,
        accountId: null,
        chainId: 'near:mainnet'
      }),
      null
    )
  })
})

function catalogAccount({ walletId, accountId, active, mainAccountId, privateExecutionAddress }) {
  return {
    walletId,
    accountId,
    accountIndex: 0,
    active,
    walletSource: { kind: 'private-key', chainFamily: 'near' },
    networks: [
      {
        chain: { id: 'near:mainnet', family: 'near' },
        addresses: [{ value: mainAccountId, preferredForReceive: true }],
        ...(privateExecutionAddress === undefined ? {} : { privateExecutionAddress })
      }
    ]
  }
}
