import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  parseAbi,
  parseAbiParameters
} from 'viem'

import {
  assertEvmTaskCall,
  EvmSimulationUnavailableError,
  FOUR_MEME_BSC,
  planEvmTrade
} from '@noir-wallet/bsc-trade'

function evmAddress(label) {
  return `0x${createHash('sha256').update(label).digest('hex').slice(0, 40)}`
}

const FOUR_MEME_ABI = parseAbi([
  'function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)',
  'function tryBuy(address token, uint256 amount, uint256 funds) view returns (address tokenManager, address quote, uint256 estimatedAmount, uint256 estimatedCost, uint256 estimatedFee, uint256 amountMsgValue, uint256 amountApproval, uint256 amountFunds)',
  'function trySell(address token, uint256 amount) view returns (address tokenManager, address quote, uint256 funds, uint256 fee)',
  'function buyTokenAMAP(address token, uint256 funds, uint256 minAmount) payable',
  'function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds)',
  'function buyWithEth(uint256 origin, address token, address to, uint256 funds, uint256 minAmount) payable',
  'function sellForEth(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)',
  'function sellForEth(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)',
  'function sell(address token, uint256 amount, uint256 minFunds, uint256 payout, bytes data)',
  'function getPair(address tokenA, address tokenB) view returns (address pair)',
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)'
])
const ZERO = '0x0000000000000000000000000000000000000000'
const USDT = '0x55d398326f99059ff775485246999027b3197955'
// 4Gacha's buy that takes BNB along.
const GACHA_BUY = '0x995ee6da'
const GACHA_BUY_PARAMETERS = parseAbiParameters(
  'address token, uint256 funds, uint256 minAmount, uint256 option, bytes data'
)

function gachaBuyCall(token, funds, minimum, value, option = 0n, extra = '0x') {
  return {
    to: FOUR_MEME_BSC.gacha,
    value: value.toString(),
    data: `${GACHA_BUY}${encodeAbiParameters(GACHA_BUY_PARAMETERS, [token, funds, minimum, option, extra]).slice(2)}`
  }
}

test('a task address signs only the four.meme and PancakeSwap calls the wallet plans', () => {
  const leg = evmAddress('guard-leg')
  const token = evmAddress('guard-token')
  const other = evmAddress('guard-other')
  const { helper3, tokenManager2, gacha, pancakeRouter, wbnb } = FOUR_MEME_BSC
  const max = 2n ** 256n - 1n
  const deadline = 1_800_000_000n
  const call = (to, functionName, args, value = 0n) => ({
    to,
    value: value.toString(),
    data: encodeFunctionData({ abi: FOUR_MEME_ABI, functionName, args })
  })
  const planned = [
    call(tokenManager2, 'buyTokenAMAP', [token, 10n, 1n], 10n),
    call(tokenManager2, 'sellToken', [0n, token, 10n, 1n]),
    call(helper3, 'buyWithEth', [0n, token, leg, 10n, 1n], 10n),
    call(helper3, 'sellForEth', [0n, token, 10n, 1n, 0n, ZERO]),
    call(
      pancakeRouter,
      'swapExactETHForTokensSupportingFeeOnTransferTokens',
      [1n, [wbnb, token], leg, deadline],
      10n
    ),
    call(
      pancakeRouter,
      'swapExactETHForTokensSupportingFeeOnTransferTokens',
      [1n, [wbnb, USDT, token], leg, deadline],
      10n
    ),
    call(pancakeRouter, 'swapExactTokensForETHSupportingFeeOnTransferTokens', [
      10n,
      1n,
      [token, USDT, wbnb],
      leg,
      deadline
    ]),
    call(pancakeRouter, 'swapExactTokensForETHSupportingFeeOnTransferTokens', [
      10n,
      1n,
      [USDT, wbnb],
      leg,
      deadline
    ]),
    gachaBuyCall(token, 10n, 1n, 10n),
    // A USDT-priced 4Gacha buy names its funds in USDT, not in the BNB it carries.
    gachaBuyCall(token, 4_500n, 1n, 10n),
    call(gacha, 'sell', [token, 10n, 1n, 2n, '0x']),
    // A ZEC task's 4Gacha trades carry no BNB: it pays bnbZEC it approved and is paid in it.
    gachaBuyCall(token, 10n, 1n, 0n),
    call(gacha, 'sell', [token, 10n, 1n, 0n, '0x']),
    call(FOUR_MEME_BSC.zec, 'approve', [gacha, max]),
    // Nor does its TokenManager2 buy, which takes the bnbZEC it approved.
    call(tokenManager2, 'buyTokenAMAP', [token, 10n, 1n]),
    call(FOUR_MEME_BSC.zec, 'approve', [tokenManager2, max]),
    call(token, 'approve', [tokenManager2, max]),
    call(token, 'approve', [gacha, max]),
    call(token, 'approve', [pancakeRouter, max]),
    call(USDT, 'approve', [pancakeRouter, max])
  ]
  for (const item of planned) expect(() => assertEvmTaskCall(item, leg)).not.toThrow()

  const refused = [
    // Tokens bought for someone else, or a buy whose funds differ from the BNB it carries.
    call(helper3, 'buyWithEth', [0n, token, other, 10n, 1n], 10n),
    call(helper3, 'buyWithEth', [0n, token, leg, 5n, 1n], 10n),
    call(tokenManager2, 'buyTokenAMAP', [token, 11n, 1n], 10n),
    // A third-party fee taken from a sale, or a sale of another holder's tokens.
    call(helper3, 'sellForEth', [0n, token, 10n, 1n, 100n, ZERO]),
    call(helper3, 'sellForEth', [0n, token, 10n, 1n, 0n, other]),
    call(helper3, 'sellForEth', [0n, token, other, 10n, 1n, 0n, ZERO]),
    // A referral origin, or BNB carried by a sale.
    call(tokenManager2, 'sellToken', [7n, token, 10n, 1n]),
    call(tokenManager2, 'sellToken', [0n, token, 10n, 1n], 1n),
    // Proceeds to someone else, a path through another token, or a buy of USDT itself.
    call(pancakeRouter, 'swapExactTokensForETHSupportingFeeOnTransferTokens', [
      10n,
      1n,
      [token, wbnb],
      other,
      deadline
    ]),
    call(
      pancakeRouter,
      'swapExactETHForTokensSupportingFeeOnTransferTokens',
      [1n, [wbnb, other, token], leg, deadline],
      10n
    ),
    call(
      pancakeRouter,
      'swapExactETHForTokensSupportingFeeOnTransferTokens',
      [1n, [wbnb, USDT], leg, deadline],
      10n
    ),
    // A 4Gacha trade with a signed request or another option, a sale carrying BNB, and bnbZEC
    // approved for a contract that does not trade it.
    gachaBuyCall(token, 10n, 1n, 10n, 0n, '0x01'),
    gachaBuyCall(token, 10n, 1n, 10n, 1n),
    gachaBuyCall(token, 10n, 1n, 0n, 0n, '0x01'),
    call(FOUR_MEME_BSC.zec, 'approve', [helper3, max]),
    gachaBuyCall(USDT, 10n, 1n, 10n),
    call(gacha, 'sell', [token, 10n, 1n, 1n, '0x']),
    call(gacha, 'sell', [token, 10n, 1n, 2n, '0x01']),
    call(gacha, 'sell', [token, 10n, 1n, 2n, '0x'], 1n),
    { ...gachaBuyCall(token, 10n, 1n, 10n), to: other },
    // Approvals beyond the trading contracts, and USDT for anything but PancakeSwap.
    call(token, 'approve', [helper3, max]),
    call(token, 'approve', [other, max]),
    call(USDT, 'approve', [tokenManager2, max]),
    call(USDT, 'approve', [gacha, max]),
    call(wbnb, 'approve', [pancakeRouter, max]),
    // Moving tokens out, and the right call to a contract the wallet does not trade on.
    call(token, 'transfer', [other, 10n]),
    call(other, 'buyWithEth', [0n, token, leg, 10n, 1n], 10n),
    { to: helper3, value: '0', data: '0x' }
  ]
  for (const item of refused) {
    expect(() => assertEvmTaskCall(item, leg)).toThrow('Task addresses only sign')
  }
})

const ROUTER_ABI = parseAbi([
  'function multicall(uint256 deadline, bytes[] data) payable',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable'
])

test('a task address swaps BNB and a ZEC-priced token only through bnbZEC, and only to itself', () => {
  const leg = evmAddress('router-leg')
  const token = evmAddress('router-token')
  const other = evmAddress('router-other')
  const { pancakeSmartRouter, wbnb, zec } = FOUR_MEME_BSC
  const self = '0x0000000000000000000000000000000000000002'
  const step = (functionName, args) => encodeFunctionData({ abi: ROUTER_ABI, functionName, args })
  const pool = (tokenIn, tokenOut, amountIn, changes = {}) =>
    step('exactInputSingle', [
      {
        tokenIn,
        tokenOut,
        fee: 2500,
        recipient: self,
        amountIn,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0n,
        ...changes
      }
    ])
  const pair = (path, amountIn, to) => step('swapExactTokensForTokens', [amountIn, 1n, path, to])
  const unwrap = to => step('unwrapWETH9', [1n, to])
  const call = (steps, value = 0n) => ({
    to: pancakeSmartRouter,
    value: value.toString(),
    data: step('multicall', [1_800_000_000n, steps])
  })
  const approve = (asset, spender) => ({
    to: asset,
    value: '0',
    data: encodeFunctionData({
      abi: FOUR_MEME_ABI,
      functionName: 'approve',
      args: [spender, 2n ** 256n - 1n]
    })
  })
  const buyPool = pool(wbnb, zec, 10n)
  const buyPair = pair([zec, token], 0n, leg)
  const salePair = pair([token, zec], 10n, self)
  const salePool = pool(zec, wbnb, 0n)

  for (const item of [
    call([buyPool, buyPair], 10n),
    call([salePair, salePool, unwrap(leg)]),
    approve(token, pancakeSmartRouter)
  ]) {
    expect(() => assertEvmTaskCall(item, leg)).not.toThrow()
  }
  for (const item of [
    // Anyone but the leg paid, on either side.
    call([buyPool, pair([zec, token], 0n, other)], 10n),
    call([salePair, salePool, unwrap(other)]),
    call([pair([token, zec], 10n, other), salePool, unwrap(leg)]),
    call([salePair, pool(zec, wbnb, 0n, { recipient: other }), unwrap(leg)]),
    // More or less BNB than the call carries, or a step that leaves something behind.
    call([pool(wbnb, zec, 9n), buyPair], 10n),
    call([buyPool, pair([zec, token], 5n, leg)], 10n),
    call([salePair, pool(zec, wbnb, 5n), unwrap(leg)]),
    call([salePair, salePool, unwrap(leg)], 1n),
    // Another pool or path, a sale where a buy belongs, and steps missing or added.
    call([pool(wbnb, zec, 10n, { fee: 100 }), buyPair], 10n),
    call([pool(wbnb, other, 10n), buyPair], 10n),
    call([buyPool, pair([zec, other, token], 0n, leg)], 10n),
    call([buyPool, pair([token, zec], 0n, leg)], 10n),
    call([buyPool], 10n),
    call([salePair, salePool]),
    call([buyPool, buyPair, unwrap(other)], 10n),
    call([salePair, salePool, unwrap(leg), unwrap(other)]),
    // The leg's own bnbZEC is never this router's to take.
    approve(zec, pancakeSmartRouter)
  ]) {
    expect(() => assertEvmTaskCall(item, leg)).toThrow('Task addresses only sign')
  }
})

const ZEC = FOUR_MEME_BSC.zec
const GWEI = 1_000_000_000n
const TOKENS_PER_ZEC = 1_000n
const ZEC_TRADE_ABI = parseAbi([
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)'
])

/**
 * One four.meme token priced in bnbZEC, as BSC runs it: TokenManager2 charges 1%, checks a sale's
 * minimum before that fee, takes sales in whole gwei only, fills a buy as far as the curve goes and
 * stops trading a full curve; a graduated token trades on PancakeSwap V2, less its tax.
 */
function fourMemeZecChain({ token, leg, graduated = false, left = 10n ** 24n, tax = 0n }) {
  const chain = { simulationDown: false, held: 0n }
  const afterTax = amount => amount - (amount * tax) / 100n
  const pancake = (from, amount) =>
    from === ZEC ? amount * TOKENS_PER_ZEC : amount / TOKENS_PER_ZEC
  const run = (state, call) => {
    if (BigInt(call.value) !== 0n) throw new Error('No BNB goes along')
    const to = call.to.toLowerCase()
    const { functionName, args } = decodeFunctionData({
      abi: [...FOUR_MEME_ABI, ...ZEC_TRADE_ABI],
      data: call.data
    })
    const pay = (amount, minimum) => {
      if (amount < minimum) throw new Error('Slippage')
      return amount
    }
    if (functionName === 'balanceOf') return { [ZEC]: state.zec, [token]: state.held }[to] ?? 0n
    if (functionName === 'approve') {
      state.approved.add(`${to}:${args[0].toLowerCase()}`)
      return 1n
    }
    const spends = asset => {
      if (!state.approved.has(`${asset}:${to}`)) throw new Error('allowance')
    }
    if (to === FOUR_MEME_BSC.tokenManager2 && !graduated && state.left > 0n) {
      if (functionName === 'buyTokenAMAP') {
        spends(ZEC)
        const [, funds, minimum] = args
        const taken = funds < state.left ? funds : state.left
        state.held += pay(afterTax(taken * TOKENS_PER_ZEC), minimum)
        state.zec -= taken
        state.left -= taken
        return 0n
      }
      if (functionName === 'sellToken') {
        spends(token)
        const [, , amount, minimum] = args
        if (amount % GWEI !== 0n) throw new Error('GW')
        const gross = pay(amount / TOKENS_PER_ZEC, minimum)
        state.held -= amount
        state.zec += afterTax(gross - gross / 100n)
        return 0n
      }
    }
    if (to === FOUR_MEME_BSC.pancakeRouter && graduated) {
      const [amountIn, minimum, path, recipient] = args
      const [from, out] = path.map(item => item.toLowerCase())
      if (recipient.toLowerCase() !== leg) throw new Error('recipient')
      spends(from)
      if (from === ZEC) {
        state.zec -= amountIn
        state.held += pay(afterTax(pancake(ZEC, amountIn)), minimum)
      } else {
        if (out !== ZEC) throw new Error('path')
        state.held -= amountIn
        state.zec += pay(pancake(token, afterTax(amountIn)), minimum)
      }
      return 0n
    }
    throw new Error('Disabled')
  }
  const port = {
    blockNumber: async () => 100n,
    estimateGas: async () => '0x30d40',
    async call(to, data) {
      const { functionName, args } = decodeFunctionData({ abi: FOUR_MEME_ABI, data })
      const result = value =>
        encodeFunctionResult({ abi: FOUR_MEME_ABI, functionName, result: value })
      const manager = FOUR_MEME_BSC.tokenManager2
      if (functionName === 'getTokenInfo') {
        return result([2n, manager, ZEC, 1n, 100n, 0n, 1n, 1n, 1n, 1n, 1n, graduated])
      }
      if (functionName === 'tryBuy') {
        const funds = args[2]
        const taken = funds < left ? funds : left
        const fee = taken / 100n
        return result([manager, ZEC, taken * TOKENS_PER_ZEC, taken - fee, fee, 0n, funds, funds])
      }
      if (functionName === 'trySell') {
        const gross = args[1] / TOKENS_PER_ZEC
        return result([manager, ZEC, gross - gross / 100n, gross / 100n])
      }
      if (functionName === 'getAmountsOut') {
        const [amountIn, path] = args
        return result([amountIn, pancake(path[0].toLowerCase(), amountIn)])
      }
      if (functionName === 'allowance') return result(2n ** 256n - 1n)
      throw new Error(`unexpected call ${functionName}`)
    },
    async simulate({ blocks }) {
      if (chain.simulationDown) throw new EvmSimulationUnavailableError('down')
      let state = { zec: 10n ** 24n, held: chain.held, left, approved: new Set() }
      return blocks.map(calls =>
        calls.map(call => {
          const next = { ...state, approved: new Set(state.approved) }
          try {
            const word = run(next, call)
            state = next
            const returnData = `0x${word.toString(16).padStart(64, '0')}`
            return { success: true, returnData, gasUsed: 100_000n, nativeIn: 0n }
          } catch {
            return { success: false, returnData: '0x', gasUsed: 30_000n, nativeIn: 0n }
          }
        })
      )
    }
  }
  const plan = async (side, amountIn, pay = 'zec') => {
    const planned = await planEvmTrade(port, {
      side,
      token,
      leg,
      amountIn: amountIn.toString(),
      slippageBps: 100,
      nowMs: 1_800_000_000_000,
      pay
    })
    // Whatever it plans, the check before signing lets through.
    assertEvmTaskCall(planned, leg)
    const { functionName, args } = decodeFunctionData({
      abi: [...FOUR_MEME_ABI, ...ZEC_TRADE_ABI],
      data: planned.data
    })
    return { ...planned, functionName, args }
  }
  return { chain, plan }
}

test('a ZEC task buys and sells a four.meme token priced in ZEC on its curve', async () => {
  const token = evmAddress('zec-curve-token')
  const leg = evmAddress('zec-curve-leg')
  const { chain, plan } = fourMemeZecChain({ token, leg, tax: 3n })
  const { tokenManager2 } = FOUR_MEME_BSC

  // It pays exactly what was asked in bnbZEC, whole gwei or not, and no BNB.
  const spent = 5_000_000_000_000_123n
  const received = (spent * TOKENS_PER_ZEC * 97n) / 100n
  const bought = await plan('buy', spent)
  expect(bought).toMatchObject({
    route: 'four.meme',
    to: tokenManager2,
    value: '0',
    spender: tokenManager2,
    amountIn: spent.toString(),
    outAmount: received.toString(),
    functionName: 'buyTokenAMAP'
  })
  expect(bought.args.slice(1)).toEqual([spent, (received * 99n) / 100n])

  // A sale goes out in whole gwei. TokenManager2 checks its minimum before the fee and the tax,
  // and the leg is told what reaches it after both.
  chain.held = 5_000_000_000_123_456_789n
  const amount = 5_000_000_000_000_000_000n
  const gross = amount / TOKENS_PER_ZEC
  const sold = await plan('sell', chain.held)
  expect(sold).toMatchObject({
    to: tokenManager2,
    value: '0',
    spender: tokenManager2,
    amountIn: ((chain.held / GWEI) * GWEI).toString(),
    functionName: 'sellToken'
  })
  const whole = await plan('sell', amount)
  expect(whole.args.slice(2)).toEqual([amount, (gross * 99n) / 100n])
  expect(whole.outAmount).toBe(((((gross * 99n) / 100n) * 97n) / 100n).toString())

  // A return sells without the node's simulation too, and for a task found on chain, which no
  // longer says it pays in ZEC.
  chain.simulationDown = true
  const returned = await plan('sell', amount, 'bnb')
  expect(returned).toMatchObject({ to: tokenManager2, functionName: 'sellToken' })
  expect(returned.args).toEqual(whole.args)
  await expect(plan('buy', spent)).rejects.toThrow('could not check this buy')
})

test('a four.meme buy that would empty a ZEC curve is refused, as it could not be sold back', async () => {
  const token = evmAddress('zec-full-token')
  const leg = evmAddress('zec-full-leg')
  const { plan } = fourMemeZecChain({ token, leg, left: 10n ** 16n })
  await expect(plan('buy', 2n * 10n ** 16n)).rejects.toThrow('buy less')
  await expect(plan('buy', 10n ** 16n)).rejects.toThrow('Selling this token right after buying')
  await expect(plan('buy', 9n * 10n ** 15n)).resolves.toMatchObject({ route: 'four.meme' })
})

test('a ZEC task trades a graduated four.meme token on PancakeSwap against bnbZEC, less its tax', async () => {
  const token = evmAddress('zec-graduated-token')
  const leg = evmAddress('zec-graduated-leg')
  const { chain, plan } = fourMemeZecChain({ token, leg, graduated: true, tax: 3n })
  const { pancakeRouter } = FOUR_MEME_BSC
  const spent = 5n * 10n ** 15n
  const received = (spent * TOKENS_PER_ZEC * 97n) / 100n
  const bought = await plan('buy', spent)
  expect(bought).toMatchObject({
    route: 'pancakeswap-v2',
    to: pancakeRouter,
    value: '0',
    spender: pancakeRouter,
    outAmount: received.toString()
  })
  expect(bought.args[1]).toBe((received * 99n) / 100n)
  expect(bought.args[2].map(item => item.toLowerCase())).toEqual([ZEC, token])

  chain.held = received
  const back = (received * 97n) / 100n / TOKENS_PER_ZEC
  const sold = await plan('sell', received)
  expect(sold).toMatchObject({ to: pancakeRouter, outAmount: back.toString() })
  expect(sold.args.slice(0, 2)).toEqual([received, (back * 99n) / 100n])
  expect(sold.args[2].map(item => item.toLowerCase())).toEqual([token, ZEC])
})

test('a BNB task does not buy four.meme tokens priced in ZEC', async () => {
  const leg = evmAddress('bnb-task-leg')
  for (const graduated of [false, true]) {
    const token = evmAddress(`bnb-task-token-${graduated}`)
    const { plan } = fourMemeZecChain({ token, leg, graduated })
    await expect(plan('buy', 10n ** 16n, 'bnb')).rejects.toThrow('Only a ZEC task buys')
  }
})
