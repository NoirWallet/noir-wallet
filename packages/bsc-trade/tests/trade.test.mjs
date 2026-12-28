import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem'

import { assertEvmTaskCall, FOUR_MEME_BSC } from '@noir-wallet/bsc-trade'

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
    call(FOUR_MEME_BSC.zec, 'approve', [tokenManager2, max]),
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
