import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ed25519 } from '@noble/curves/ed25519'
import { base58, base64 } from '@scure/base'
import { PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { encodeFunctionData, erc20Abi, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const { RheaSwapSessionCoordinator } =
  await import('../../../src/background/swap/rhea/rhea-swap-session-coordinator.ts')
const { ChromeRheaSwapQuoteStore } = await import('../../../src/background/swap/rhea/rhea-swap.ts')
const { RheaSwapCatalogClient } =
  await import('../../../src/services/swap/rhea/rhea-swap-catalog-client.ts')
const { parseOmniAccountResult, parseRheaSwapReviewView } =
  await import('../../../src/services/swap/rhea/rhea-swap-runtime.ts')
const { prepareOmniTradeExecution } =
  await import('../../../src/services/swap/omni-trade/execution.ts')
const { RHEA_SWAP_MAX_QUOTE_AGE_MS } =
  await import('../../../src/core/transactions/rhea-swap-quote-validity.ts')

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
const mcaAccountId = 'test.multica.near'
const token = `0x${'22'.repeat(20)}`
const bridge = `0x${'33'.repeat(20)}`
const intent = { recipient: 'alice.near', tokenOut: 'wrap.near', minAmountOut: '90' }
const message = (signature, business = intent) =>
  JSON.stringify({ b: { s: [business, signature] } })
const bridgeAbi = parseAbi(['function initTransfer(address,uint128,uint128,uint128,string,string)'])

function swap(sender, chain, tokenIn) {
  const signer = { chain, identityKey: sender }
  const route = {
    router: 'omniTrade',
    fromChain: chain === 'evm' ? '56' : 'solana',
    toChain: 'near',
    amountIn: '100',
    minAmountOut: '90'
  }
  return {
    executionId: 'swap',
    request: {
      ...route,
      ...intent,
      tokenIn,
      sender,
      expectedOut: '95',
      enableOmniTrade: true,
      mca: { signer, mcaAccountId }
    },
    raw: {
      ...route,
      chainType: 'cross-chain',
      isCrossChain: true,
      estimatedOut: '95',
      tokenIn: { address: tokenIn, symbol: 'USDC', decimals: 6 },
      tokenOut: { address: intent.tokenOut, symbol: 'NEAR', decimals: 24 },
      executionType: 'mca-message-bridge',
      mcaSigning: { signer: { ...signer }, messageToSign: JSON.stringify(intent) },
      bridgeMessage: message(''),
      bridgeMessageSignaturePath: '/b/s/1'
    }
  }
}

function approval(amount) {
  return {
    spender: bridge,
    tx: {
      to: token,
      value: '0',
      chainId: 56,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [bridge, amount] })
    }
  }
}

function evmTx(payload) {
  return {
    to: bridge,
    value: '1',
    chainId: 56,
    data: encodeFunctionData({
      abi: bridgeAbi,
      functionName: 'initTransfer',
      args: [token, 100n, 0n, 1n, `near:${mcaAccountId}`, payload]
    })
  }
}

function evm() {
  const input = swap(account.address.toLowerCase(), 'evm', token)
  input.raw.unsignedTx = evmTx(message(''))
  input.raw.approve = approval(100n)
  input.signMessage = message => account.signMessage({ message })
  input.finalize = async ({ signature, mcaSigning }) => {
    assert.match(signature, /^[\da-f]{130}$/)
    assert.equal(mcaSigning.messageToSign, JSON.stringify(intent))
    return { tx: evmTx(message(signature)), orderId: 'order' }
  }
  return input
}

const depositAddress = 't1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs'
const zcashSender = 'tex16dn6q2he97g552dq5e8ll8p6cnecatcnh8jxqp'

function registerZecStorage(business) {
  const registrations = business.tx_requests.map(({ FunctionCall }) => ({
    FunctionCall: {
      receiver_id: FunctionCall.receiver_id,
      function_calls: [
        {
          method_name: 'storage_deposit',
          args: JSON.stringify({ account_id: mcaAccountId, registration_only: true }),
          gas: '5000000000000',
          deposit: '1250000000000000000000'
        }
      ]
    }
  }))
  business.tx_requests.unshift(...registrations)
}

function zcash(edit = () => {}) {
  const recipient = account.address.toLowerCase()
  const input = swap(recipient, 'evm', 'zec')
  const tokenOut = '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
  const nearMappedToken = `bnb-${tokenOut}.omdep.near`
  delete input.raw.bridgeMessage
  delete input.raw.bridgeMessageSignaturePath
  const fee = { entry: { tokenFee: '2', nativeFee: '0' }, exit: { tokenFee: '0', nativeFee: '1' } }
  const route = { fromChain: 'zcash', toChain: '56' }
  Object.assign(input.request, route, {
    sender: zcashSender,
    recipient,
    tokenOut,
    fee,
    quoteMinAmountOut: '90'
  })
  const transfer = (receiver_id, gas, args) => ({
    FunctionCall: {
      receiver_id,
      function_calls: [
        { method_name: 'ft_transfer_call', args: JSON.stringify(args), gas, deposit: '1' }
      ]
    }
  })
  const destination = { fee: '0', native_token_fee: '1', recipient: `bnb:${account.address}` }
  const business = {
    nonce: '3',
    deadline: String(Date.now() + 600000),
    tx_requests: [
      transfer('zec.omft.near', '85000000000000', {
        amount: '98',
        receiver_id: 'wzec.tokenwrap.near',
        msg: JSON.stringify({
          type: 'wrap',
          min_amount_out: '95',
          wrapped_token_id: nearMappedToken
        })
      }),
      transfer(nearMappedToken, '60000000000000', {
        amount: '95',
        receiver_id: 'omni.bridge.near',
        msg: JSON.stringify(destination)
      })
    ]
  }
  edit(business)
  Object.assign(input.raw, route, {
    mcaAccountId,
    bridgeMessageRecipient: mcaAccountId,
    nearMappedToken,
    nearToken: 'zec.omft.near',
    nearAmount: '98',
    nearMappedAmount: '95',
    recipient,
    sender: zcashSender,
    fee,
    tokenIn: { address: 'zec', symbol: 'ZEC', decimals: 8, isNative: true },
    tokenOut: { address: tokenOut, symbol: 'ZEC', decimals: 18, isNative: false }
  })
  Object.assign(input.raw.mcaSigning, {
    business,
    signerWalletJson: JSON.stringify({ EVM: recipient.slice(2) }),
    messageToSign: JSON.stringify(business)
  })
  input.signMessage = message => account.signMessage({ message })
  input.finalize = async () => ({
    tx: { kind: 'utxo_transfer', amount: '100', decimals: 8, depositAddress },
    deposit: { depositAddress, orderId: 'order' }
  })
  return input
}

test('Zcash Omni Trade binds the BSC signer and rejects altered finalized deposits', async () => {
  const wrongSigner = zcash()
  wrongSigner.request.mca.signer.identityKey = bridge
  wrongSigner.raw.mcaSigning.signer.identityKey = bridge
  await assert.rejects(
    prepareOmniTradeExecution({ ...wrongSigner, signMessage: assert.fail }),
    /account/
  )
  for (const edit of [
    business => {
      registerZecStorage(business)
      business.tx_requests[1] = business.tx_requests[0]
    },
    business => {
      registerZecStorage(business)
      const call = business.tx_requests[0].FunctionCall.function_calls[0]
      call.args = call.args.replace(mcaAccountId, 'other.near')
    },
    business => business.tx_requests.push(business.tx_requests[1]),
    business => {
      const call = business.tx_requests[0].FunctionCall.function_calls[0]
      call.args = call.args.replace('wzec.tokenwrap.near', 'wzec.wtoken.stg.ref-dev-team.near')
    },
    business => {
      const call = business.tx_requests[1].FunctionCall.function_calls[0]
      call.args = call.args.replace(account.address, bridge)
    },
    business => {
      business.deadline = '1'
    }
  ]) {
    await assert.rejects(
      prepareOmniTradeExecution({ ...zcash(edit), signMessage: assert.fail }),
      /Omni Trade/
    )
  }
  const input = zcash()
  for (const change of [{ amount: '101' }, { decimals: 18 }, { depositAddress: zcashSender }]) {
    await assert.rejects(
      prepareOmniTradeExecution({
        ...input,
        finalize: async () => {
          const result = await input.finalize()
          Object.assign(result.tx, change)
          return result
        }
      }),
      /Zcash/
    )
  }
})

test('only a fresh, explicitly confirmed Omni Trade review can sign and become a wallet transaction', context =>
  checkReview(context, evm()))

test('Zcash Omni Trade recovers the ZEC deposit and funding scope after BSC business signing', context =>
  checkReview(context, zcash(registerZecStorage)))

async function checkReview(context, input) {
  const { sender, recipient, fromChain, toChain, amountIn, mca } = input.request
  const scope = { walletId: 'wallet:omni', accountId: 'account:omni', purpose: 'wallet-swap' }
  if (fromChain === 'zcash') scope.zcashFundingSource = 'transparent'
  const request = {
    fromChain,
    toChain,
    amountIn,
    sender,
    recipient,
    slippageBps: 50,
    tokenIn: { ...input.raw.tokenIn, chain: fromChain },
    tokenOut: { ...input.raw.tokenOut, chain: toChain }
  }
  let signatures = 0
  let time = Date.now()
  const now = () => time
  context.mock.method(globalThis, 'fetch', async (_, init) => {
    const { params } = JSON.parse(init.body)
    const hash = 'A'.repeat(44)
    if (params.request_type === 'view_account')
      return Response.json({ result: { code_hash: hash } })
    const value = params.method_name === 'get_mca_by_wallet' ? mca.mcaAccountId : hash
    return Response.json({
      result: { result: [...new TextEncoder().encode(JSON.stringify(value))] }
    })
  })
  const client = new RheaSwapCatalogClient({
    now,
    baseUrl: 'https://swap.test',
    accessTokens: { swap: 'offline', send: 'offline' },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body)
      const path = new URL(url).pathname
      if (path.endsWith('/quote')) {
        assert.equal(body.enableOmniTrade, true)
        return Response.json({
          code: 0,
          data: {
            bestQuote: {
              router: 'omniTrade',
              amountOut: '95',
              minAmountOut: '90',
              fee: input.request.fee ?? '1'
            }
          }
        })
      }
      if (path.endsWith('/finalize'))
        return Response.json({ code: 0, data: await input.finalize(body) })
      assert.deepEqual(body.mca, mca)
      assert.equal(body.sender, sender)
      assert.equal(body.quoteMinAmountOut, '90')
      assert.deepEqual(body.fee, input.request.fee ?? '1')
      return Response.json({ code: 0, data: input.raw })
    }
  })
  const records = {}
  const previous = globalThis.chrome
  context.after(() => {
    globalThis.chrome = previous
  })
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return structuredClone(key === null ? records : { [key]: records[key] })
        },
        async set(items) {
          Object.assign(records, structuredClone(items))
        }
      }
    }
  }
  const sessions = new ChromeRheaSwapQuoteStore()
  const service = new RheaSwapSessionCoordinator(client, sessions, { now, enableOmniTrade: true })
  const first = await service.quote(request, undefined, scope)
  const wallet = {
    ...scope,
    sender: mca.signer.identityKey,
    fromChain: '56',
    quoteHandle: first.quoteHandle,
    unlockEpoch: 'initial',
    rpcUrl: 'https://near.test',
    assertActive: async () => {},
    fund: assert.fail,
    signMessage: message => {
      signatures++
      return input.signMessage(message)
    }
  }
  const check = async () =>
    parseOmniAccountResult(
      await service.resolveOmniTrade(first.quoteHandle, { kind: 'check' }, wallet, {
        get: async () => null
      })
    )
  const confirm = (state, change = {}) =>
    service.confirmOmniTrade(state.quote.quoteHandle, state.payloadFingerprint, {
      ...wallet,
      quoteHandle: state.quote.quoteHandle,
      ...change
    })
  await assert.rejects(service.prepare(first.quoteHandle), /account review/)
  if (fromChain !== 'zcash') {
    const old = await check()
    const state = await check()
    await assert.rejects(confirm(old), /expired/)
    await assert.rejects(confirm(state, { accountId: 'another' }), /account changed/)
    await assert.rejects(confirm(state, { unlockEpoch: 'relocked' }), /expired/)
    await assert.rejects(confirm({ ...state, payloadFingerprint: 'a'.repeat(64) }), /expired/)
    await assert.rejects(service.prepare(state.quote.quoteHandle), /account review/)
    time += RHEA_SWAP_MAX_QUOTE_AGE_MS
    await assert.rejects(confirm(state), /quote expired/)
  }
  const fresh = await check()
  assert.equal(fresh.sender, mca.signer.identityKey)
  await assert.rejects(confirm(fresh, { sender: bridge }), /account changed/)
  assert.equal(signatures, 0)
  const review = parseRheaSwapReviewView(await confirm(fresh))
  await assert.rejects(confirm(fresh))
  assert.equal(signatures, 1)
  const restarted = new RheaSwapSessionCoordinator(client, new ChromeRheaSwapQuoteStore(), { now })
  const build = await restarted.readPreparedBuild(review.quoteHandle)
  assert.equal(build.order.orderId, 'order')
  assert.equal(build.raw.mcaSigning, undefined)
  if (fromChain === 'zcash') {
    assert.equal(review.execution.kind, 'zcash-transfer')
    assert.equal(build.request.sender, zcashSender)
    const transfer = {
      executionId: review.executionId,
      to: depositAddress,
      amountZats: amountIn,
      fundingSource: 'transparent'
    }
    await restarted.readZcashTransferDeadline(review.quoteHandle, transfer)
    await assert.rejects(
      restarted.readZcashTransferDeadline(review.quoteHandle, {
        ...transfer,
        fundingSource: 'shielded'
      }),
      /funding source/
    )
    return
  }
  const plan = await restarted.readEvmTransactionPlan(review.quoteHandle)
  assert.equal(plan.transaction.to, bridge)
  assert.equal(plan.executionId, review.executionId)
}

test('Omni Trade rejects unbound messages, identities and approvals before requesting a signature', async () => {
  for (const change of [
    raw => (raw.mcaSigning.signer.identityKey = bridge),
    raw => (raw.bridgeMessageSignaturePath = '/b/s/0'),
    raw => (raw.bridgeMessage = message('already signed')),
    ...[
      { ...intent, recipient: 'bob.near' },
      { ...intent, tx_requests: [{}] },
      { nonce: '4' },
      { ...intent, action: 'withdraw' }
    ].map(other => raw => {
      raw.mcaSigning.messageToSign = JSON.stringify(other)
      raw.bridgeMessage = message('', other)
      raw.unsignedTx = evmTx(raw.bridgeMessage)
    }),
    raw => (raw.approve = approval(101n))
  ]) {
    const input = evm()
    change(input.raw)
    await assert.rejects(
      prepareOmniTradeExecution({ ...input, signMessage: assert.fail }),
      /Omni Trade/
    )
  }
})

test('Omni Trade verifies the signer before finalize and binds the signature, approval and route', async () => {
  const input = evm()
  await assert.rejects(
    prepareOmniTradeExecution({
      ...input,
      signMessage: () => input.signMessage('different'),
      finalize: assert.fail
    }),
    /signature/
  )
  for (const override of [
    { tx: evmTx(message('wrong')) },
    { approve: approval(101n) },
    { fromChain: '1' },
    { deposit: { orderId: 'other' } }
  ]) {
    await assert.rejects(
      prepareOmniTradeExecution({
        ...input,
        finalize: async body => ({ ...(await input.finalize(body)), ...override })
      }),
      /Omni Trade/
    )
  }
})

test('Omni Trade binds Solana legacy and v0 instructions even when the payer is unchanged', async () => {
  const seed = new Uint8Array(32).fill(7)
  const payerKey = new PublicKey(ed25519.getPublicKey(seed))
  const input = swap(payerKey.toBase58(), 'solana', PublicKey.default.toBase58())
  const business = {
    ...intent,
    mcaAccountId,
    tokenIn: input.request.tokenIn,
    amountIn: '100'
  }
  input.raw.mcaSigning.messageToSign = JSON.stringify(business)
  input.raw.bridgeMessage = message('', business)
  input.signMessage = async text =>
    base58.encode(ed25519.sign(new TextEncoder().encode(text), seed))
  for (const version of ['legacy', 'v0']) {
    const tx = (signature, marker = 1) => {
      const payload = Buffer.from(message(signature, business))
      const data = Buffer.alloc(5 + payload.length, marker)
      data.writeUInt32LE(payload.length, 1)
      payload.copy(data, 5)
      const body = new TransactionMessage({
        payerKey,
        recentBlockhash: PublicKey.default.toBase58(),
        instructions: [{ programId: PublicKey.default, keys: [], data }]
      })
      const wire = new VersionedTransaction(
        version === 'legacy' ? body.compileToLegacyMessage() : body.compileToV0Message()
      )
      return { version, transaction: base64.encode(wire.serialize()), format: 'base64' }
    }
    input.raw.unsignedTx = tx('')
    input.finalize = async ({ signature }) => tx(signature)
    assert.equal((await prepareOmniTradeExecution(input)).execution.kind, 'solana-transaction')
    await assert.rejects(
      prepareOmniTradeExecution({ ...input, finalize: async ({ signature }) => tx(signature, 2) }),
      /finalized bridge/
    )
  }
})
