import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectOwnedTransparentZcashRefundAddress } from '../../../src/background/dapp/shield/shield-dapp-coordinator.ts'
import { quoteShieldDappRoute } from '../../../src/services/shield/dapp/quote.ts'

const transparent = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
const sapling = `zs${'a'.repeat(76)}`
const scope = {
  network: 'mainnet',
  keyDomainId: 'wallet:one',
  accountId: 'account:one'
}

function account(refundAddresses) {
  return {
    network: 'mainnet',
    walletId: scope.keyDomainId,
    accountId: scope.accountId,
    refundAddresses
  }
}

test('Zcash receive quotes refund to the active account transparent address', () => {
  assert.equal(
    selectOwnedTransparentZcashRefundAddress({
      network: 'mainnet',
      scope,
      account: account([sapling, transparent])
    }),
    transparent
  )
})

test('Zcash receive quotes reject an account without a transparent refund address', () => {
  assert.throws(
    () =>
      selectOwnedTransparentZcashRefundAddress({
        network: 'mainnet',
        scope,
        account: account([sapling])
      }),
    /Shield quote refund address is invalid/
  )
  assert.throws(
    () =>
      selectOwnedTransparentZcashRefundAddress({
        network: 'mainnet',
        scope,
        account: undefined
      }),
    /Shield quote refund address is invalid/
  )
  assert.throws(
    () =>
      selectOwnedTransparentZcashRefundAddress({
        network: 'mainnet',
        scope,
        account: { ...account([transparent]), accountId: 'account:other' }
      }),
    /Shield quote refund address is invalid/
  )
})

test('Zcash receive quotes only expose deposits with the bound refund address and a fresh deadline', async () => {
  const signerId = '0x1111111111111111111111111111111111111111'
  const deadline = '2030-01-01T00:00:00.000Z'
  const expiresAt = Date.parse(deadline)
  const source = {
    chainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
    assetId: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133',
    protocolAssetId: 'nep141:zec.omft.near',
    symbol: 'ZEC',
    decimals: 8
  }
  const quoteRequest = {
    originAsset: source.protocolAssetId,
    destinationAsset: source.protocolAssetId,
    swapType: 'EXACT_INPUT',
    amount: '10000000',
    confidentiality: 'basic',
    depositType: 'ORIGIN_CHAIN',
    refundType: 'ORIGIN_CHAIN',
    recipientType: 'CONFIDENTIAL_INTENTS',
    recipient: signerId,
    slippageTolerance: 50
  }
  const depositAddress = 't1FazKjJrRcf8fsDn5znxJzb9EzAW55dYfv'
  const quoteReceive = (refundTo, now) =>
    quoteShieldDappRoute(
      { action: 'receive', amount: '0.1', source },
      {
        source,
        signerId,
        catalog: { resolveTransferDestinationToken: () => source },
        authorizeReceiveQuote: async () => ({ refundTo: transparent, viewer: {} }),
        now: () => now,
        api: {
          async quote(request) {
            assert.equal(request.refundTo, transparent)
            return {
              quoteRequest: { ...quoteRequest, refundTo },
              quote: { amountIn: '10000000', amountOut: '9900000', depositAddress, deadline }
            }
          }
        }
      }
    )
  const quote = await quoteReceive(transparent, expiresAt - 1)
  assert.equal(quote.depositAddress, depositAddress)
  assert.equal(quote.expiresAt, expiresAt)
  await assert.rejects(quoteReceive(signerId, expiresAt - 1), /does not match the requested funding route/)
  await assert.rejects(quoteReceive(transparent, expiresAt), /does not match the requested funding route/)
})
