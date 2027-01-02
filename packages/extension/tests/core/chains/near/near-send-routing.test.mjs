import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  NEAR_MAINNET_WRAPPED_ASSET_ID,
  NEAR_WRAPPED_PROTOCOL_ASSET_ID
} from '../../../../src/core/chains/near/near-portfolio-assets.ts'
import {
  NEAR_PRIVATE_SEND_DEPOSIT_MODE,
  describeNearPrivateSendRoute,
  nearPrivatePreparationMatches,
  parseNearPublicOneClickDeposit
} from '../../../../src/services/send/near-send-routing.ts'

const deadline = '2026-11-24T06:00:00.000Z'
const main = 'alice.near'
const implicitMain = '11'.repeat(32)
const pea = 'cd'.repeat(32)
const depositAddress = 'ab'.repeat(32)
const recipient = 'bob.near'
const amountRaw = '1000'

function routeInput(overrides = {}) {
  const { account, ...rest } = overrides
  return {
    chainId: 'near:mainnet',
    source: 'main',
    assetId: 'near:mainnet/slip44:397',
    amountRaw,
    recipient,
    slippageTolerance: 100,
    deadline,
    account: {
      accountIndex: 4,
      keySource: 'software',
      mainAccountId: main,
      peaImplicitAccountId: pea,
      ...account
    },
    ...rest
  }
}

function publicQuote(overrides = {}) {
  const { quote, quoteRequest, ...rest } = overrides
  return {
    dry: false,
    quote: { amountIn: amountRaw, depositAddress, ...quote },
    quoteRequest: {
      dry: false,
      originAsset: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
      destinationAsset: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
      depositMode: 'SIMPLE',
      confidentiality: 'basic',
      amount: amountRaw,
      refundTo: main,
      recipient,
      ...quoteRequest
    },
    ...rest
  }
}

function assertPrivateQuote(request) {
  assert.equal(request.confidentiality, 'basic')
  assert.equal(request.depositMode, NEAR_PRIVATE_SEND_DEPOSIT_MODE)
  assert.equal(request.dry, false)
  assert.equal(request.originAsset, 'nep141:wrap.near')
  assert.equal(request.destinationAsset, NEAR_WRAPPED_PROTOCOL_ASSET_ID)
  assert.equal(request.referral, 'noir_send')
  assert.equal(request.quoteWaitingTimeMs, 6000)
  assert.equal(Object.hasOwn(request, 'memo'), false)
  assert.equal(Object.hasOwn(request, 'depositMemo'), false)
  assert.equal(Object.hasOwn(request, 'appId'), false)
  assert.equal(Object.hasOwn(request, 'chainId'), false)
  const serialized = JSON.stringify(request)
  assert.equal(serialized.includes('slip44:397'), false)
  assert.equal(serialized.includes('nep141:near'), false)
  assert.equal(serialized.includes('"native"'), false)
  assert.equal(serialized.includes('"near"'), false)
}

describe('NEAR private send routing', () => {
  it('rejects invalid signer indices before quoting an Incognito send', () => {
    for (const accountIndex of [-1, 1.5, 0x80000000]) {
      const result = describeNearPrivateSendRoute(
        routeInput({ source: 'incognito', account: { accountIndex } })
      )
      assert.equal(result.ok, false)
      assert.equal(result.code, 'invalid-request')
    }
    const accepted = describeNearPrivateSendRoute(
      routeInput({ source: 'incognito', account: { accountIndex: 0x7fffffff } })
    )
    assert.equal(accepted.signing.accountIndex, 0x7fffffff)
  })

  it('quotes wNEAR for a private route and does not build a public transfer', () => {
    const described = describeNearPrivateSendRoute(
      routeInput({ recipient: pea, assetId: 'near:mainnet/slip44:397' })
    )
    assert.equal(described.ok, true)
    if (!described.ok) return
    assert.equal(described.phase, 'quote')
    assert.equal(described.recipientRole, 'incognito')
    assert.equal(described.signing.kind, 'near-transaction')
    assert.equal(described.signing.signerId, main)
    assert.equal(described.signing.accountIndex, 4)
    assert.equal(Object.hasOwn(described, 'intentsDeposit'), false)
    assertPrivateQuote(described.quoteRequest)
    assert.equal(described.quoteRequest.recipient, pea)
    assert.equal(described.quoteRequest.refundTo, main)
    const serialized = JSON.stringify(described)
    assert.equal(serialized.includes('native-transfer'), false)
    assert.equal(serialized.includes('slip44:397'), false)
  })

  it('funds with one intents deposit after a public 1Click quote', () => {
    const described = describeNearPrivateSendRoute(
      routeInput({
        source: 'incognito',
        assetId: NEAR_MAINNET_WRAPPED_ASSET_ID,
        recipient: main,
        quote: publicQuote({
          quoteRequest: { refundTo: pea, recipient: main }
        })
      })
    )
    assert.equal(described.ok, true)
    if (!described.ok) return
    assert.equal(described.phase, 'intents-deposit')
    assert.equal(described.recipientRole, 'main')
    assert.equal(described.confidentiality, 'basic')
    assert.equal(described.signing.kind, 'pea-near-transaction')
    assert.equal(described.signing.accountIndex, 4)
    assert.equal(described.signing.signerId, pea)
    assertPrivateQuote(described.quoteRequest)
    assert.equal(described.intentsDeposit.kind, 'intents-deposit')
    assert.equal(described.intentsDeposit.transactionCount, 1)
    assert.equal(described.intentsDeposit.chainId, 'near:mainnet')
    assert.equal(described.intentsDeposit.assetId, 'near:mainnet/nep141:wrap.near')
    assert.equal(described.intentsDeposit.depositAddress, depositAddress)
    assert.equal(described.intentsDeposit.signerId, pea)
    assert.equal(described.intentsDeposit.amountRaw, amountRaw)
    assert.notEqual(described.intentsDeposit.depositAddress, pea)
    assert.equal(Object.hasOwn(described.intentsDeposit, 'memo'), false)
    assert.equal(Object.hasOwn(described.intentsDeposit, 'transactions'), false)
    const prepared = {
      assetId: NEAR_MAINNET_WRAPPED_ASSET_ID,
      recipient: depositAddress,
      amountRaw,
      signerId: pea
    }
    assert.equal(nearPrivatePreparationMatches(prepared, described), true)
    assert.equal(nearPrivatePreparationMatches({ ...prepared, recipient: main }, described), false)
    assert.equal(
      nearPrivatePreparationMatches({ ...prepared, assetId: 'near:mainnet/slip44:397' }, described),
      false
    )
    assert.equal(Object.hasOwn(described, 'memo'), false)
  })

  it('lets an imported NEAR key sign only account index 0', () => {
    const imported = describeNearPrivateSendRoute(
      routeInput({
        source: 'incognito',
        account: { accountIndex: 0, keySource: 'imported', mainAccountId: implicitMain }
      })
    )
    assert.equal(imported.ok, true)
    if (!imported.ok) return
    assert.equal(imported.signing.kind, 'pea-near-transaction')
    assert.equal(imported.signing.accountIndex, 0)
    const rejected = describeNearPrivateSendRoute(
      routeInput({
        account: { accountIndex: 2, keySource: 'imported', mainAccountId: implicitMain }
      })
    )
    assert.equal(rejected.ok, false)
    if (rejected.ok) return
    assert.equal(rejected.code, 'unsupported-signer')
    assert.match(rejected.message, /account index 0/)
    assert.equal(JSON.stringify(rejected).includes(implicitMain), false)
  })

  it('returns a typed failure instead of a direct Main-to-PEA transfer', () => {
    const preview = describeNearPrivateSendRoute(
      routeInput({
        recipient: pea,
        quote: { dry: true, quote: { amountIn: amountRaw, depositAddress } }
      })
    )
    assert.equal(preview.ok, false)
    if (preview.ok) return
    assert.equal(preview.code, 'invalid-quote')
    assert.match(preview.message, /preview quote cannot fund/)
    assert.equal(Object.hasOwn(preview, 'intentsDeposit'), false)
    assert.equal(JSON.stringify(preview).includes('native-transfer'), false)

    const direct = describeNearPrivateSendRoute(
      routeInput({
        recipient: pea,
        quote: publicQuote({
          quote: { depositAddress: pea },
          quoteRequest: { recipient: pea }
        })
      })
    )
    assert.equal(direct.ok, false)
    if (direct.ok) return
    assert.equal(direct.code, 'unfundable-destination')
    assert.match(direct.message, /cannot fund the destination/)
    assert.equal(JSON.stringify(direct).includes(pea), false)
    const refundedToDeposit = describeNearPrivateSendRoute(
      routeInput({
        source: 'incognito',
        recipient: main,
        quote: publicQuote({
          quote: { depositAddress: pea },
          quoteRequest: { refundTo: pea, recipient: main }
        })
      })
    )
    assert.equal(refundedToDeposit.code, 'unfundable-destination')

    const missing = describeNearPrivateSendRoute(
      routeInput({
        source: 'incognito',
        account: { peaImplicitAccountId: null }
      })
    )
    assert.equal(missing.ok, false)
    if (missing.ok) return
    assert.equal(missing.code, 'unfundable-destination')
    assert.match(missing.message, /no Incognito NEAR address/)
  })

  it('uses the selected hardware identity for signing and refunds without public fallback', () => {
    const hardwareMain = describeNearPrivateSendRoute(
      routeInput({ account: { keySource: 'hardware' }, assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID })
    )
    assert.equal(hardwareMain.ok, true)
    assert.equal(hardwareMain.signing.kind, 'near-transaction')
    assert.equal(hardwareMain.signing.signerId, main)
    assert.equal(hardwareMain.quoteRequest.refundTo, main)
    const hardware = describeNearPrivateSendRoute(
      routeInput({ source: 'incognito', account: { keySource: 'hardware' } })
    )
    assert.equal(hardware.ok, true)
    assert.equal(hardware.signing.signerId, pea)
    assert.equal(hardware.quoteRequest.refundTo, pea)
    const unbound = describeNearPrivateSendRoute(
      routeInput({
        source: 'incognito',
        account: { keySource: 'hardware', peaImplicitAccountId: null }
      })
    )
    assert.equal(unbound.ok, false)
    assert.equal(unbound.code, 'unfundable-destination')
  })

  it('rejects quote asset ids other than wNEAR', () => {
    for (const assetId of [
      'near',
      'native',
      'nep141:near',
      'slip44:397',
      'near:mainnet/near',
      'near:mainnet/native',
      'near:mainnet/nep141:usdc.near'
    ]) {
      const result = describeNearPrivateSendRoute(routeInput({ assetId }))
      assert.equal(result.ok, false)
      if (result.ok) continue
      assert.equal(result.code, 'unsupported-asset')
      assert.equal(result.message, 'Private NEAR sends use wNEAR.')
      assert.equal(JSON.stringify(result).includes(assetId), false)
    }
    const echoed = parseNearPublicOneClickDeposit(
      publicQuote({ quote: { originAsset: 'nep141:near' } }),
      { amountRaw, recipient, refundTo: main }
    )
    assert.equal(echoed.ok, false)
    if (echoed.ok) return
    assert.equal(echoed.code, 'unsupported-asset')
    assert.equal(JSON.stringify(echoed).includes('nep141:near'), false)
  })

  it('validates the public deposit address and does not interpret a confidential quote', () => {
    const expected = { amountRaw, recipient, refundTo: main }
    const accepted = parseNearPublicOneClickDeposit(publicQuote(), expected)
    assert.deepEqual(accepted, { ok: true, depositAddress })

    const cases = [
      [
        { quote: { amountIn: amountRaw, depositAddress: depositAddress.toUpperCase() } },
        /deposit address/
      ],
      [{ quote: { amountIn: amountRaw, depositAddress: 'aa'.repeat(31) } }, /deposit address/],
      [
        { quote: { amountIn: amountRaw, depositAddress: `0x${depositAddress}` } },
        /deposit address/
      ],
      [{ quote: { amountIn: amountRaw, depositAddress: 'deposit.near' } }, /deposit address/],
      [{ quote: { amountIn: amountRaw, depositAddress, memo: 'required' } }, /memo/],
      [{ memo: 'required', quote: { amountIn: amountRaw, depositAddress } }, /memo/],
      [publicQuote({ quoteRequest: { memo: 'required' } }), /memo/],
      [publicQuote({ quoteRequest: { depositMode: 'MEMO' } }), /deposit mode/],
      [{ dry: true, quote: { amountIn: amountRaw, depositAddress } }, /preview quote/],
      [
        { quote: { amountIn: amountRaw, depositAddress, confidentiality: 'basic' } },
        /cannot fund this transfer/
      ],
      [publicQuote({ quote: { amountIn: '999' } }), /amount does not match/]
    ]
    for (const [value, message] of cases) {
      const result = parseNearPublicOneClickDeposit(value, expected)
      assert.equal(result.ok, false)
      if (result.ok) continue
      assert.equal(result.code, 'invalid-quote')
      assert.match(result.message, message)
      assert.equal(Object.hasOwn(result, 'depositAddress'), false)
    }
  })

  it('rejects testnet before quoting a mainnet route', () => {
    const testnet = describeNearPrivateSendRoute(routeInput({ chainId: 'near:testnet' }))
    assert.equal(testnet.ok, false)
    if (testnet.ok) return
    assert.equal(testnet.code, 'invalid-request')
    assert.match(testnet.message, /NEAR mainnet/)
  })
})
