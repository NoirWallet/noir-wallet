import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  parseAbi,
  parseAbiParameters
} from 'viem'

import {
  approveTaskFundingLoop,
  createRecoveredTaskFundingLoop,
  createTaskFundingLoop,
  markTaskDeliverySubmitted,
  openTaskDeliveryAttempt,
  parseTaskFundingLoop,
  recordTaskPendingTransaction,
  startTaskFundingUnwind,
  taskFundingChainId,
  taskFundingFamily,
  taskFundingReviewContent,
  updateTaskDelivery,
  TASK_STEP_GAP_MAX_MS,
  TASK_STEP_GAP_MIN_MS
} from '../../../src/core/services/task-funding/index.ts'
import {
  ChromeTaskFundingLoopStore,
  TaskFundingLoopService,
  TaskRefusedError
} from '../../../src/background/task-funding-loop.ts'
import { createTaskZcashFundingPort } from '../../../src/background/task-zcash-funding.ts'
import { ChromeTaskPeaStore, TaskPeaService } from '../../../src/background/task-pea.ts'
import { toCaip25ErrorShape } from '../../../src/background/multichain-session-dapp-handler.ts'
import { WorkbenchDAppHandler } from '../../../src/background/workbench-dapp-handler.ts'
import {
  createEvmJsonRpcReader,
  createTokenVenueCache,
  EvmSimulationUnavailableError,
  EvmTradeRefusedError,
  EvmTransactionRejectedError,
  FOUR_MEME_BSC,
  planEvmTrade,
  TOKEN_VENUE_TTL_MS
} from '@noir-wallet/bsc-trade'
import { createJupiterTokenInfoReader } from '../../../src/core/services/task-funding/jupiter-tokens.ts'
import {
  buildTaskWalletTask,
  taskStatus,
  taskWalletsUsd
} from '../../../src/core/services/task-funding/task-wallets.ts'
import { taskPeaAppId } from '../../../src/infrastructure/keyring/multichain/raw-wallet-engine.ts'

const BSC = 'eip155:56'
const BNB = Object.freeze({
  assetId: 'eip155:56/slip44:714',
  protocolAssetId: 'nep141:bnb.omdep.near',
  chainName: 'bsc',
  symbol: 'BNB',
  decimals: 18,
  mint: null
})
const ZCASH = 'bip122:00040fe8ec8471911baa1db1266ea15d'
const SHIELD_ZEC = Object.freeze({
  assetId: `${ZCASH}/slip44:133`,
  protocolAssetId: 'nep141:zec.omft.near',
  chainName: 'zec',
  symbol: 'ZEC',
  decimals: 8,
  mint: null
})
const SCOPE = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'key-domain:task-funding-evm-test',
  accountId: 'account:task-funding-evm-test',
  accountIndex: 0
})
const GAS_PRICE = 100_000_000n // 0.1 gwei

function evmAddress(label) {
  return `0x${createHash('sha256').update(label).digest('hex').slice(0, 40)}`
}

function evmHash(label) {
  return `0x${createHash('sha256').update(label).digest('hex')}`
}

function seededBytes(seed) {
  let counter = 0
  return length => {
    const bytes = new Uint8Array(length)
    for (let offset = 0; offset < length; offset += 32) {
      const block = createHash('sha256').update(`${seed}:${counter++}`).digest()
      bytes.set(block.subarray(0, Math.min(32, length - offset)), offset)
    }
    return bytes
  }
}

function memoryLoopStore() {
  const loops = new Map()
  const load = id => parseTaskFundingLoop(structuredClone(loops.get(id)))
  return {
    async get(id) {
      return loops.has(id) ? load(id) : null
    },
    async list() {
      return [...loops.keys()].map(load)
    },
    async put(loop) {
      if (loops.has(loop.loopId)) throw new Error('exists')
      loops.set(loop.loopId, structuredClone(parseTaskFundingLoop(loop)))
    },
    async update(id, update) {
      const next = parseTaskFundingLoop(update(load(id)))
      loops.set(id, structuredClone(next))
      return next
    },
    async delete(id) {
      loops.delete(id)
    }
  }
}

function evmTasks(legCount) {
  const task = {
    schemaVersion: 1,
    scope: SCOPE,
    taskSequence: 9,
    scene: 'generic',
    createdAt: 0,
    updatedAt: 0,
    legs: Array.from({ length: legCount }, (_, legIndex) => ({
      legIndex,
      family: 'evm',
      appId: taskPeaAppId(9, legIndex),
      address: evmAddress(`bsc-leg:${legIndex}`),
      state: 'active',
      stateChangedAt: 0
    }))
  }
  const created = []
  return {
    task,
    created,
    createTask: async input => {
      created.push(input)
      return task
    },
    listTasks: async () => [task],
    retireLegs: async (_scope, _sequence, legIndexes, isEmpty) => {
      for (const legIndex of legIndexes) {
        const leg = task.legs[legIndex]
        if (leg.state !== 'retired' && (await isEmpty(leg))) {
          task.legs[legIndex] = { ...leg, state: 'retired' }
        }
      }
      return task
    }
  }
}

/** A BSC chain where balances are kept per block, so balance changes can be read per block. */
function fakeBsc() {
  const state = {
    block: 100,
    tokens: new Map(),
    tokenBalances: new Map(),
    allowances: new Map(),
    balances: new Map(),
    history: new Map(),
    receipts: new Map(),
    nonces: new Map(),
    code: new Map(),
    broadcasts: [],
    signed: [],
    // The addresses of each batched read of nonces and balances, in order.
    accountReads: []
  }
  const setBalance = (address, wei) => {
    state.block += 1
    state.balances.set(address, BigInt(wei))
    state.history.set(`${address}:${state.block}`, BigInt(wei))
    return state.block
  }
  const balanceAt = (address, block) => {
    let value = 0n
    for (let at = 0; at <= block; at += 1) {
      const known = state.history.get(`${address}:${at}`)
      if (known !== undefined) value = known
    }
    return value
  }
  const port = {
    chainId: BSC,
    nativeAsset: async () => BNB,
    shieldZecAsset: async () => SHIELD_ZEC,
    getBalance: async (address, block) =>
      (block === undefined
        ? (state.balances.get(address) ?? 0n)
        : balanceAt(address, block)
      ).toString(),
    getNonce: async address => state.nonces.get(address) ?? 0,
    getAccounts: async addresses => {
      state.accountReads.push([...addresses])
      if (state.accountsDown) throw new Error('batch read failed')
      return addresses.map(address => ({
        nonce: state.nonces.get(address) ?? 0,
        balance: (state.balances.get(address) ?? 0n).toString()
      }))
    },
    getGasPrice: async () => GAS_PRICE.toString(),
    getCode: async address => state.code.get(address) ?? '0x',
    getReceipt: async hash => state.receipts.get(hash) ?? null,
    getBlockTimestamp: async block => 1_700_000_000_000 + block * 3_000,
    // Every node refuses the transaction, or none answers, when the test says so.
    broadcast: async raw => {
      if (state.nodes === 'refuse') throw new EvmTransactionRejectedError()
      if (state.nodes === 'down') throw new Error('eth_sendRawTransaction failed')
      state.broadcasts.push(raw)
    },
    call: async (to, data) => fourMemeCall(state, to, data),
    blockNumber: async () => BigInt(state.block),
    simulate: async input => simulateCalls(state, input),
    estimateGas: async ({ to, data }) => {
      const token = state.revertingTo === to ? to : null
      if (token || (data !== '0x' && state.revertAll)) throw new Error('execution reverted: A')
      return '300000'
    },
    sign: async ({ scope, appId, transaction, check }) => {
      const leg = state.legByAppId(appId)
      // The wallet's own reading of the transaction, as the signer reports it.
      check({
        from: leg,
        to: transaction.to,
        nonce: String(transaction.nonce),
        valueWei: transaction.value,
        gasLimit: transaction.gasLimit,
        gasPriceWei: transaction.gasPrice,
        calldataByteLength: (transaction.input.length - 2) / 2,
        calldata: state.tamperCalldata ?? transaction.input
      })
      const signedTransaction = `0x${Buffer.from(JSON.stringify({ appId, transaction })).toString('hex')}`
      const hash = evmHash(signedTransaction)
      state.signed.push({ scope, appId, transaction, hash })
      return { signedTransaction, hash }
    }
  }
  return { state, port, setBalance }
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
  'function decimals() view returns (uint8)',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function getTokenV8Safe(address token) view returns ((uint8 status, uint256 reserve, uint256 circulatingSupply, uint256 price, uint8 tokenVersion, uint256 r, uint256 h, uint256 k, uint256 dexSupplyThresh, address quoteTokenAddress, bool nativeToQuoteSwapEnabled, bytes32 extensionID, uint256 buyTaxRate, uint256 sellTaxRate, address pool, uint256 progress, uint8 lpFeeProfile, uint8 dexId))',
  'function nftGate(address token) view returns (address)',
  'function quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256)',
  'function swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) payable returns (uint256)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
  'function multicall(bytes[] data) payable returns (bytes[] results)',
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)'
])
// PancakeSwap's Smart Router, which swaps through bnbZEC's V3 pool and a V2 pair in one call.
const ROUTER_ABI = parseAbi([
  'function multicall(uint256 deadline, bytes[] data) payable',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to) payable',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable'
])
function routerSteps(data) {
  const decode = item => decodeFunctionData({ abi: ROUTER_ABI, data: item })
  return decode(data).args[1].map(decode)
}
const ZERO = '0x0000000000000000000000000000000000000000'
const USDT = '0x55d398326f99059ff775485246999027b3197955'
const ZEC = FOUR_MEME_BSC.zec
// PancakeSwap V3's BNB/bnbZEC pool: a BNB is 0.7 ZEC, and a ZEC 1.4 BNB.
const zecForBnb = wei => (wei * 7n) / 10n
const bnbForZec = zec => (zec * 14n) / 10n
// Flap's Portal: a ZEC or a BNB buys 1000 tokens, and 1000 tokens sell for one.
function flapState(token) {
  return {
    status: token?.flap ? (token.graduated ? 4 : 1) : 0,
    reserve: 0n,
    circulatingSupply: 0n,
    price: 0n,
    tokenVersion: 0,
    r: 0n,
    h: 0n,
    k: 0n,
    dexSupplyThresh: 0n,
    quoteTokenAddress: token?.quote ?? ZERO,
    nativeToQuoteSwapEnabled: false,
    extensionID: `0x${'0'.repeat(64)}`,
    buyTaxRate: 0n,
    sellTaxRate: 0n,
    pool: ZERO,
    progress: 0n,
    lpFeeProfile: 0,
    dexId: 0
  }
}
// 4Gacha's buy that takes BNB along, and its tokens(address) record.
const GACHA_BUY = '0x995ee6da'
const GACHA_BUY_PARAMETERS = parseAbiParameters(
  'address token, uint256 funds, uint256 minAmount, uint256 option, bytes data'
)
const GACHA_TOKENS = '0xe4860339'

function decodedGachaBuy(signed) {
  const { input } = signed.transaction
  expect(input.slice(0, 10)).toBe(GACHA_BUY)
  return decodeAbiParameters(GACHA_BUY_PARAMETERS, `0x${input.slice(10)}`)
}

const word = value => value.toString(16).padStart(64, '0')

/**
 * four.meme's helper and 4Gacha contract, PancakeSwap's router and factory, and token contracts,
 * priced at fixed rates. A token may be from the 4Gacha template, carry a tax in percent on what
 * a trade delivers, or refuse every sale.
 */
function fourMemeCall(state, to, data) {
  const target = to.toLowerCase()
  if (data.startsWith(GACHA_TOKENS)) {
    if (target !== FOUR_MEME_BSC.gacha) throw new Error(`unexpected call ${data.slice(0, 10)}`)
    const token = `0x${data.slice(34)}`.toLowerCase()
    const found = state.tokens.get(token)
    if (!found?.gacha) return `0x${word(0n).repeat(22)}`
    const record = Array.from({ length: 24 }, () => word(0n))
    record[0] = word(1n)
    record[3] = word(BigInt(token))
    record[9] = word(BigInt(found.quote ?? FOUR_MEME_BSC.wbnb))
    return `0x${record.join('')}`
  }
  const { functionName, args } = decodeFunctionData({ abi: FOUR_MEME_ABI, data })
  const result = value => encodeFunctionResult({ abi: FOUR_MEME_ABI, functionName, result: value })
  if (target === FOUR_MEME_BSC.pancakeFactory && functionName === 'getPair') {
    const token = args[0].toLowerCase()
    const found = state.tokens.get(token)
    return result(found?.gacha && found.graduated ? evmAddress(`pair:${token}`) : ZERO)
  }
  if (functionName === 'getReserves') return result([10n ** 24n, 10n ** 21n, 0])
  if (target === FOUR_MEME_BSC.flapPortal && functionName === 'getTokenV8Safe') {
    return result(flapState(state.tokens.get(args[0].toLowerCase())))
  }
  if (target === FOUR_MEME_BSC.flapPortal && functionName === 'nftGate') {
    return result(state.tokens.get(args[0].toLowerCase())?.gate ?? ZERO)
  }
  if (target === FOUR_MEME_BSC.flapPortal && functionName === 'quoteExactInput') {
    return result(args[0].inputAmount / 1000n)
  }
  if (target === FOUR_MEME_BSC.pancakeV3Quoter && functionName === 'quoteExactInputSingle') {
    const { tokenIn, amountIn } = args[0]
    const out = tokenIn.toLowerCase() === ZEC ? bnbForZec(amountIn) : zecForBnb(amountIn)
    return result([out, 0n, 0, 0n])
  }
  if (target === FOUR_MEME_BSC.helper3) {
    const token = state.tokens.get(args[0].toLowerCase())
    if (!token) throw new Error('execution reverted')
    if (token.gacha || token.flap) {
      // The helper knows only its own curve's tokens.
      return result([0n, ZERO, ZERO, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, false])
    }
    if (functionName === 'getTokenInfo') {
      return result([
        2n,
        token.manager ?? FOUR_MEME_BSC.tokenManager2,
        token.quote ?? ZERO,
        1n,
        100n,
        0n,
        1n,
        1n,
        1n,
        1n,
        1n,
        token.graduated === true
      ])
    }
    if (functionName === 'tryBuy') {
      const funds = args[2]
      // A curve takes at most what it has left; four.meme refunds the rest.
      const taken =
        token.curveLeft !== undefined && funds > token.curveLeft ? token.curveLeft : funds
      const approved = token.quote === USDT || token.quote === ZEC
      return result([
        FOUR_MEME_BSC.tokenManager2,
        token.quote ?? ZERO,
        taken * 1000n,
        (taken * 99n) / 100n,
        taken - (taken * 99n) / 100n,
        approved ? 0n : funds,
        approved ? funds : 0n,
        funds
      ])
    }
    if (functionName === 'trySell') {
      const gross = args[1] / 1000n
      return result([FOUR_MEME_BSC.tokenManager2, ZERO, gross - gross / 100n, gross / 100n])
    }
  }
  if (target === FOUR_MEME_BSC.pancakeRouter && functionName === 'getAmountsOut') {
    const [amountIn, path] = args
    const amounts = [amountIn]
    for (let hop = 1; hop < path.length; hop += 1) {
      amounts.push(pancakeHop(path[hop - 1].toLowerCase(), path[hop].toLowerCase(), amounts.at(-1)))
    }
    return result(amounts)
  }
  if (functionName === 'balanceOf') {
    return result(state.tokenBalances.get(`${target}:${args[0].toLowerCase()}`) ?? 0n)
  }
  if (functionName === 'allowance') {
    return result(
      state.allowances.get(`${target}:${args[0].toLowerCase()}:${args[1].toLowerCase()}`) ?? 0n
    )
  }
  if (functionName === 'decimals') return result(18)
  throw new Error(`unexpected call ${functionName}`)
}

// PancakeSwap's prices: a BNB is 500 tokens or 450 USDT, and a USDT is 3 tokens.
function pancakeHop(from, to, amount) {
  const { wbnb } = FOUR_MEME_BSC
  if (from === ZEC) return amount * 1000n
  if (to === ZEC) return amount / 1000n
  if (from === wbnb && to === USDT) return amount * 450n
  if (from === USDT && to === wbnb) return amount / 450n
  if (from === wbnb) return amount * 500n
  if (to === wbnb) return amount / 500n
  return from === USDT ? amount * 3n : amount / 3n
}

function pancakeHops(path, amount) {
  let out = amount
  for (let hop = 1; hop < path.length; hop += 1) {
    out = pancakeHop(path[hop - 1].toLowerCase(), path[hop].toLowerCase(), out)
  }
  return out
}

/**
 * Runs calls as eth_simulateV1 does on the fake chain: each call sees what the calls before it
 * did, a reverted call changes nothing, and the BNB each call pays the sender is reported.
 */
function simulateCalls(state, { from, blocks }) {
  if (state.simulationDown) {
    throw new EvmSimulationUnavailableError('eth_simulateV1 failed: the method does not exist')
  }
  state.simulations = (state.simulations ?? 0) + 1
  const sender = from.toLowerCase()
  let tokens = new Map(state.tokenBalances)
  let native = state.balances.get(sender) ?? 0n
  return blocks.map(calls =>
    calls.map(call => {
      const value = BigInt(call.value)
      if (value > native) {
        throw new Error('This task address does not hold enough BNB for the trade and its fee')
      }
      const next = new Map(tokens)
      try {
        const effect = fakeExecute(state, next, sender, call.to.toLowerCase(), call.data, value)
        tokens = next
        native += effect.nativeIn - value
        return {
          success: true,
          returnData: effect.returnData ?? '0x',
          gasUsed: effect.gasUsed,
          nativeIn: effect.nativeIn
        }
      } catch (error) {
        return {
          success: false,
          returnData: '0x',
          gasUsed: 30_000n,
          nativeIn: 0n,
          error: `execution reverted: ${error.message}`
        }
      }
    })
  )
}

function fakeExecute(state, tokens, sender, to, data, value) {
  const held = token => tokens.get(`${token}:${sender}`) ?? 0n
  const credit = (token, amount) => tokens.set(`${token}:${sender}`, held(token) + amount)
  const debit = (token, amount) => {
    if (held(token) < amount) throw new Error('transfer amount exceeds balance')
    tokens.set(`${token}:${sender}`, held(token) - amount)
  }
  const info = token => {
    const found = state.tokens.get(token.toLowerCase())
    if (!found) throw new Error('unknown token')
    return found
  }
  // The token's own tax, taken from whatever a trade delivers.
  const taxed = (token, amount) => amount - (amount * (info(token).tax ?? 0n)) / 100n
  const sellable = token => {
    if (info(token).unsellable) throw new Error('TRANSFER_FAILED')
  }
  const atLeast = (amount, minimum) => {
    if (amount < minimum) throw new Error('Slippage')
  }
  if (data.startsWith(GACHA_BUY)) {
    if (to !== FOUR_MEME_BSC.gacha) throw new Error('unexpected call')
    const [token, funds, minimum] = decodeAbiParameters(GACHA_BUY_PARAMETERS, `0x${data.slice(10)}`)
    if (value === 0n) {
      // Without BNB along, it takes what the token is priced in from the leg.
      const received = taxed(token, funds * 1000n)
      atLeast(received, minimum)
      debit(info(token).quote, funds)
      credit(token.toLowerCase(), received)
      return { nativeIn: 0n, gasUsed: 1_050_000n }
    }
    // A token priced in USDT or bnbZEC is bought for that, swapped from the BNB sent; the rest
    // comes back.
    const usdt = info(token).quote === USDT
    const zec = info(token).quote === ZEC
    const cost = usdt ? (funds + 449n) / 450n : zec ? (funds * 10n + 6n) / 7n : funds
    if (cost > value) throw new Error('not enough BNB for the swap')
    const received = taxed(token, funds * (usdt ? 1000n : 2000n))
    atLeast(received, minimum)
    credit(token.toLowerCase(), received)
    return { nativeIn: value - cost, gasUsed: usdt ? 1_700_000n : 1_100_000n }
  }
  if (to === FOUR_MEME_BSC.pancakeSmartRouter) {
    const steps = routerSteps(data)
    if (value > 0n) {
      const [, minimum, path] = steps[1].args
      const token = path[1].toLowerCase()
      const received = taxed(token, zecForBnb(value) * 1000n)
      atLeast(received, minimum)
      credit(token, received)
      return { nativeIn: 0n, gasUsed: 400_000n }
    }
    const [amountIn, , path] = steps[0].args
    const token = path[0].toLowerCase()
    sellable(token)
    const bnb = bnbForZec(taxed(token, amountIn) / 1000n)
    atLeast(bnb, steps[2].args[0])
    debit(token, amountIn)
    return { nativeIn: bnb, gasUsed: 280_000n }
  }
  const { functionName, args } = decodeFunctionData({ abi: FOUR_MEME_ABI, data })
  if (functionName === 'balanceOf') {
    return {
      nativeIn: 0n,
      gasUsed: 25_000n,
      returnData: `0x${word(tokens.get(`${to}:${args[0].toLowerCase()}`) ?? 0n)}`
    }
  }
  if (functionName === 'approve')
    return { nativeIn: 0n, gasUsed: 46_000n, returnData: `0x${word(1n)}` }
  if (to === FOUR_MEME_BSC.tokenManager2 && functionName === 'buyTokenAMAP') {
    const [token, funds, minimum] = args
    // four.meme stops trading a token on its curve once it moves to PancakeSwap.
    if (info(token).graduated) throw new Error('Disabled')
    const received = taxed(token, funds * 1000n)
    atLeast(received, minimum)
    credit(token.toLowerCase(), received)
    if (info(token).quote === ZEC) {
      if (value !== 0n) throw new Error('bad value')
      debit(ZEC, funds)
      return { nativeIn: 0n, gasUsed: 270_000n }
    }
    return { nativeIn: value - funds, gasUsed: 200_000n }
  }
  if (to === FOUR_MEME_BSC.tokenManager2 && functionName === 'sellToken') {
    const [, token, amount, minimum] = args
    sellable(token)
    const gross = amount / 1000n
    // TokenManager2 checks the minimum before its fee and the token's tax.
    atLeast(gross, minimum)
    debit(token.toLowerCase(), amount)
    const proceeds = taxed(token, gross - gross / 100n)
    if (info(token).quote === ZEC) {
      credit(ZEC, proceeds)
      return { nativeIn: 0n, gasUsed: 200_000n }
    }
    return { nativeIn: proceeds, gasUsed: 200_000n }
  }
  if (to === FOUR_MEME_BSC.helper3 && functionName === 'buyWithEth') {
    const [, token, , funds, minimum] = args
    const { curveLeft } = info(token)
    const usdt = funds * 450n
    const taken = curveLeft !== undefined && usdt > curveLeft ? curveLeft : usdt
    const received = taxed(token, taken * 1000n)
    atLeast(received, minimum)
    credit(token.toLowerCase(), received)
    credit(USDT, usdt - taken)
    return { nativeIn: 0n, gasUsed: 300_000n }
  }
  if (to === FOUR_MEME_BSC.helper3 && functionName === 'sellForEth' && args.length === 6) {
    const [, token, amount, minimum] = args
    sellable(token)
    const usdt = amount / 1000n
    const bnb = taxed(token, (usdt - usdt / 100n) / 450n)
    atLeast(bnb, minimum)
    debit(token.toLowerCase(), amount)
    return { nativeIn: bnb, gasUsed: 300_000n }
  }
  if (to === FOUR_MEME_BSC.gacha && functionName === 'sell') {
    const [token, amount, minimum, payout] = args
    sellable(token)
    if (payout === 0n) {
      const proceeds = taxed(token, amount / 1000n)
      atLeast(proceeds, minimum)
      debit(token.toLowerCase(), amount)
      credit(info(token).quote, proceeds)
      return { nativeIn: 0n, gasUsed: 600_000n }
    }
    if (payout !== 2n) throw new Error('unknown payout')
    const usdt = info(token).quote === USDT
    const proceeds = amount / (usdt ? 1000n : 2000n)
    const paid = proceeds - proceeds / 50n
    const zec = info(token).quote === ZEC
    const bnb = taxed(token, usdt ? paid / 450n : zec ? bnbForZec(paid) : paid)
    atLeast(bnb, minimum)
    debit(token.toLowerCase(), amount)
    return { nativeIn: bnb, gasUsed: 600_000n }
  }
  if (
    to === FOUR_MEME_BSC.pancakeRouter &&
    functionName === 'swapExactETHForTokensSupportingFeeOnTransferTokens'
  ) {
    const [minimum, path] = args
    const token = path.at(-1).toLowerCase()
    const received = taxed(token, pancakeHops(path, value))
    atLeast(received, minimum)
    credit(token, received)
    return { nativeIn: 0n, gasUsed: 150_000n }
  }
  if (
    to === FOUR_MEME_BSC.pancakeRouter &&
    functionName === 'swapExactTokensForETHSupportingFeeOnTransferTokens'
  ) {
    const [amountIn, minimum, path] = args
    const token = path[0].toLowerCase()
    if (token !== USDT) sellable(token)
    const bnb = pancakeHops(path, token === USDT ? amountIn : taxed(token, amountIn))
    atLeast(bnb, minimum)
    debit(token, amountIn)
    return { nativeIn: bnb, gasUsed: 150_000n }
  }
  if (
    to === FOUR_MEME_BSC.pancakeRouter &&
    functionName === 'swapExactTokensForTokensSupportingFeeOnTransferTokens'
  ) {
    const [amountIn, minimum, path] = args
    const [from, out] = path.map(address => address.toLowerCase())
    if (from !== ZEC) sellable(from)
    const received = pancakeHops(path, from === ZEC ? amountIn : taxed(from, amountIn))
    const delivered = out === ZEC ? received : taxed(out, received)
    atLeast(delivered, minimum)
    debit(from, amountIn)
    credit(out, delivered)
    return { nativeIn: 0n, gasUsed: 160_000n }
  }
  if (to === FOUR_MEME_BSC.flapPortal && functionName === 'swapExactInput') {
    const { inputToken, outputToken, inputAmount, minOutputAmount } = args[0]
    const input = inputToken.toLowerCase()
    const output = outputToken.toLowerCase()
    if (input === ZERO || input === ZEC) {
      if (input === ZERO ? value !== inputAmount : value !== 0n) throw new Error('bad value')
      if (input === ZEC) debit(ZEC, inputAmount)
      const received = taxed(output, inputAmount * 1000n)
      atLeast(received, minOutputAmount)
      credit(output, received)
      return { nativeIn: 0n, gasUsed: 220_000n }
    }
    sellable(input)
    const proceeds = taxed(input, inputAmount / 1000n)
    atLeast(proceeds, minOutputAmount)
    debit(input, inputAmount)
    if (output === ZEC) {
      credit(ZEC, proceeds)
      return { nativeIn: 0n, gasUsed: 220_000n }
    }
    return { nativeIn: proceeds, gasUsed: 220_000n }
  }
  if (to === FOUR_MEME_BSC.pancakeV3Router && functionName === 'exactInputSingle') {
    const { amountIn, amountOutMinimum } = args[0]
    if (value !== amountIn) throw new Error('bad value')
    atLeast(zecForBnb(amountIn), amountOutMinimum)
    credit(ZEC, zecForBnb(amountIn))
    return { nativeIn: 0n, gasUsed: 120_000n }
  }
  if (to === FOUR_MEME_BSC.pancakeV3Router && functionName === 'multicall') {
    const [swap, unwrap] = args[0].map(item =>
      decodeFunctionData({ abi: FOUR_MEME_ABI, data: item })
    )
    const { amountIn, amountOutMinimum } = swap.args[0]
    const bnb = bnbForZec(amountIn)
    atLeast(bnb, amountOutMinimum)
    atLeast(bnb, unwrap.args[0])
    debit(ZEC, amountIn)
    return { nativeIn: bnb, gasUsed: 160_000n }
  }
  throw new Error(`unexpected ${functionName}`)
}

// `account.families` are the task chains enabled on the account; a test may change them.
function service({
  tasks,
  bsc,
  shield,
  now,
  wait,
  tokenInfo,
  zcash,
  store = memoryLoopStore(),
  account = { families: ['evm'] },
  // How late a step may run before its task pauses; the wallet's default.
  pauseAfterMs = () => 5 * 60_000
}) {
  bsc.state.legByAppId = appId => tasks.task.legs.find(leg => leg.appId === appId).address
  return new TaskFundingLoopService({
    store,
    loadContext: async () => {
      if (account.locked) throw new Error('Unlock Noir Wallet to continue the task')
      return {
        scope: SCOPE,
        solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        families: account.families
      }
    },
    resolveAsset: () => null,
    shield: {
      refreshBalances: async () => [
        { tokenId: BNB.protocolAssetId, available: '1000000000000000000' }
      ],
      ...shield
    },
    chain: {
      getBalance: async () => assert.fail('Solana is not read for a BSC task'),
      getTokenAccounts: async () => assert.fail('Solana is not read for a BSC task')
    },
    signer: { sign: async () => assert.fail('the Solana signer is not used') },
    swap: { quote: async () => assert.fail('no swap'), buildTransaction: async () => '' },
    tasks,
    evm: bsc.port,
    scheduleTick: async () => {},
    readPauseAfterMs: async () => pauseAfterMs(),
    ...(wait ? { wait } : {}),
    ...(tokenInfo ? { tokenInfo } : {}),
    ...(zcash ? { zcash } : {}),
    now: () => now.value,
    randomBytes: seededBytes('evm')
  })
}

function bscShield(now) {
  const plans = new Map()
  const deposits = new Map()
  const withdrawInputs = []
  const depositInputs = []
  const shield = {
    preview: async input => {
      withdrawInputs.push(input)
      return {
        amountOutRaw: (BigInt(input.source.amountRaw) - 21_584_286_650_347n).toString(),
        minimumOutputRaw: (BigInt(input.source.amountRaw) - 221_368_443_783_844n).toString(),
        expiresAt: now.value + 600_000
      }
    },
    prepare: async input => {
      withdrawInputs.push(input)
      const planId = `plan:${input.dedupKey}`
      const plan = plans.get(planId) ?? {
        planId,
        phase: 'prepared',
        approvalFingerprint: 'f'.repeat(64),
        payloadFingerprint: 'f'.repeat(64),
        approvalExpiresAt: now.value + 600_000,
        source: input.source,
        destination: { ...input.destination, address: input.externalRecipient },
        externalRecipient: input.externalRecipient,
        sourceAmountRaw: input.source.amountRaw,
        destinationAddress: input.externalRecipient,
        minimumOutputRaw: null,
        withdraws: []
      }
      plans.set(planId, plan)
      return plan
    },
    confirm: async planId => {
      plans.get(planId).phase = 'submitted'
      return plans.get(planId)
    },
    getPlan: async planId => plans.get(planId),
    cancel: async () => {},
    createExternalDeposit: async input => {
      depositInputs.push(input)
      const depositId = `deposit:${deposits.size}`
      const record = {
        depositId,
        depositAddress: evmAddress(depositId),
        amountRaw: input.source.amountRaw,
        quote: { quote: { minAmountIn: '1000000000000000' } },
        phase: 'awaiting-payment'
      }
      deposits.set(depositId, record)
      return record
    },
    refreshExternalDeposit: async depositId => deposits.get(depositId)
  }
  return { shield, plans, deposits, withdrawInputs, depositInputs }
}

test('BSC loops keep their own chain and parse alongside Solana loops', () => {
  const legs = [0, 1].map(legIndex => ({
    legIndex,
    address: evmAddress(`bsc-leg:${legIndex}`),
    deliveries: [
      {
        kind: 'principal',
        amountRaw: '12345678901234567',
        expectedOutputRaw: '12320000000000001',
        minimumOutputRaw: '12200000000000003'
      }
    ]
  }))
  const content = {
    scope: SCOPE,
    taskSequence: 9,
    evmChainId: BSC,
    principal: BNB,
    gas: null,
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100,
    legs
  }
  const loop = createTaskFundingLoop({
    ...content,
    loopId: 'loop:bsc',
    reviewFingerprint: 'b'.repeat(64),
    reviewExpiresAt: 10_000,
    now: 1_000
  })
  expect(taskFundingFamily(loop)).toBe('evm')
  expect(taskFundingChainId(loop)).toBe(BSC)
  expect(loop.solanaChainId).toBeUndefined()
  // The approved content names the EVM chain, so a review cannot be replayed on Solana.
  expect(taskFundingReviewContent(loop)).toMatchObject({ evmChainId: BSC })
  expect(taskFundingReviewContent(loop)).not.toHaveProperty('solanaChainId')

  // Exactly one chain; EVM legs need EVM addresses and fund only with the native coin.
  expect(() =>
    parseTaskFundingLoop({ ...loop, solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' })
  ).toThrow('exactly one chain')
  expect(() => parseTaskFundingLoop({ ...loop, evmChainId: 'eip155:0x38' })).toThrow('evmChainId')
  expect(() =>
    parseTaskFundingLoop({
      ...loop,
      legs: [
        { ...loop.legs[0], address: 'So11111111111111111111111111111111111111112' },
        loop.legs[1]
      ]
    })
  ).toThrow('address')
  expect(() =>
    parseTaskFundingLoop({ ...loop, principal: { ...BNB, mint: evmAddress('token') } })
  ).toThrow('native coin')

  // An EVM pending transaction carries its nonce, a 0x hash and raw hex.
  let started = approveTaskFundingLoop(loop, () => 1_100, 1_100)
  started = updateTaskDelivery(
    started,
    0,
    'principal',
    delivery =>
      markTaskDeliverySubmitted(openTaskDeliveryAttempt(delivery, 'plan:0', 1_100), 1_100),
    1_100
  )
  expect(started.legs[0].deliveries[0].state).toBe('submitted')
  expect(() =>
    recordTaskPendingTransaction(
      started,
      0,
      {
        kind: 'trade',
        signature: evmHash('t'),
        signedTransaction: '0xabcd',
        lastValidBlockHeight: 5,
        sentAt: 1_200,
        feeLamports: '2100000000000'
      },
      1_200
    )
  ).toThrow()
})

test('only the loop of a BSC task found on chain has addresses without funding', () => {
  const found = createRecoveredTaskFundingLoop({
    loopId: 'loop:found',
    scope: SCOPE,
    taskSequence: 9,
    evmChainId: BSC,
    principal: BNB,
    slippageBps: 100,
    reviewFingerprint: 'c'.repeat(64),
    legs: [{ legIndex: 0, address: evmAddress('found:0') }],
    now: 1_000
  })
  // It waits for the user like a paused task, though nothing ran late.
  expect(found).toMatchObject({ stage: 'funding', approvedAt: 1_000, recoveredAt: 1_000 })
  expect(found.legs[0].deliveries).toEqual([])
  expect(taskStatus(found)).toBe('paused')
  // Any other loop funds every address, and was reviewed here.
  const { recoveredAt: _found, ...funded } = found
  expect(() => parseTaskFundingLoop(funded)).toThrow('deliveries do not match')
  expect(() =>
    parseTaskFundingLoop({
      ...found,
      legs: [
        {
          ...found.legs[0],
          deliveries: [
            {
              kind: 'principal',
              amountRaw: '1',
              expectedOutputRaw: '1',
              minimumOutputRaw: '1',
              releaseAt: 1_000,
              state: 'planned',
              attempts: []
            }
          ]
        }
      ]
    })
  ).toThrow('deliveries do not match')
})

test('a BSC task leg is funded from Shield, sweeps its whole balance back and retires', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const bsc = fakeBsc()
  const { shield, plans, deposits, withdrawInputs, depositInputs } = bscShield(now)
  const runner = service({ tasks, bsc, now, shield })

  const review = await runner.createReview({
    legCount: 2,
    principal: 'bnb',
    totalRaw: '30000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  const loopId = review.loop.loopId
  expect(tasks.created[0].legFamilies).toEqual(['evm', 'evm'])
  expect(review.loop.evmChainId).toBe(BSC)
  // Shield pays out on BSC, to the task address itself.
  expect(withdrawInputs.every(input => input.destination.chainId === BSC)).toBe(true)
  expect(withdrawInputs.map(input => input.externalRecipient).sort()).toEqual(
    tasks.task.legs.map(leg => leg.address).sort()
  )

  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  let loop = (await runner.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['submitted', 'submitted'])

  // The payout lands as an internal transfer: only the balance change across its block shows it.
  for (const leg of loop.legs) {
    const planId = leg.deliveries[0].attempts.at(-1).fundingPlanId
    const received = BigInt(leg.deliveries[0].expectedOutputRaw)
    const block = bsc.setBalance(leg.address, received)
    const hash = evmHash(`payout:${leg.legIndex}`)
    bsc.state.receipts.set(hash, { status: 'success', blockNumber: block, feeRaw: '0' })
    Object.assign(plans.get(planId), { phase: 'ready', withdraws: [{ transactionHash: hash }] })
  }
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['arrived', 'arrived'])
  for (const leg of loop.legs) {
    const attempt = leg.deliveries[0].attempts.at(-1)
    expect(attempt.receivedRaw).toBe(leg.deliveries[0].expectedOutputRaw)
    expect(attempt.arrivedAt).toBeGreaterThan(1_700_000_000_000)
  }

  await runner.endTask(loopId)
  loop = (await runner.get(loopId)).loop
  const first = loop.legs.find(leg => leg.unwindAfter === undefined)
  const second = loop.legs.find(leg => leg.unwindAfter !== undefined)
  await runner.tick()
  expect(bsc.state.signed).toHaveLength(1)
  const sweep = bsc.state.signed[0]
  const balance = bsc.state.balances.get(first.address)
  // The whole balance leaves, less exactly the fee a plain transfer pays at this gas price.
  expect(BigInt(sweep.transaction.value)).toBe(balance - 21_000n * GAS_PRICE)
  expect(sweep.transaction).toMatchObject({
    gasLimit: '21000',
    gasPrice: GAS_PRICE.toString(),
    input: '0x',
    to: deposits.get('deposit:0').depositAddress
  })
  expect(depositInputs[0]).toMatchObject({
    refundAddress: first.address,
    source: {
      chainId: BSC,
      protocolAssetId: BNB.protocolAssetId,
      amountRaw: sweep.transaction.value
    }
  })
  // Only the one signed sweep goes out, however often it is sent.
  expect(new Set(bsc.state.broadcasts).size).toBe(1)
  loop = (await runner.get(loopId)).loop
  expect(loop.legs.find(leg => leg.legIndex === first.legIndex).pending).toMatchObject({
    kind: 'sweep',
    signature: sweep.hash,
    nonce: 0
  })

  // Not yet mined: the same signed bytes go out again, nothing new is signed.
  await runner.tick()
  const sentBefore = bsc.state.broadcasts.length
  expect(bsc.state.signed).toHaveLength(1)
  expect(bsc.state.broadcasts.length).toBeGreaterThanOrEqual(sentBefore)
  expect(new Set(bsc.state.broadcasts).size).toBe(1)

  // Mined: the leg is empty, its deposit settles, and it retires.
  const mined = bsc.setBalance(first.address, 0n)
  bsc.state.receipts.set(sweep.hash, {
    status: 'success',
    blockNumber: mined,
    feeRaw: (21_000n * GAS_PRICE).toString()
  })
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  const firstLeg = loop.legs.find(leg => leg.legIndex === first.legIndex)
  expect(firstLeg.unwind.state).toBe('depositing')
  expect(firstLeg.transactions.at(-1)).toMatchObject({
    kind: 'sweep',
    outcome: 'confirmed',
    nativeDeltaRaw: (-balance).toString()
  })
  Object.assign(deposits.get('deposit:0'), {
    phase: 'ready',
    settledOutputRaw: sweep.transaction.value
  })
  await runner.tick()
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  expect(loop.legs.find(leg => leg.legIndex === first.legIndex).unwind.state).toBe('retired')
  expect(loop.legs.find(leg => leg.legIndex === second.legIndex).unwind.state).toBe('active')

  // The second leg starts only at its own time.
  now.value = second.unwindAfter
  await runner.tick()
  expect(bsc.state.signed).toHaveLength(2)
  expect(bsc.state.signed[1].transaction.to).toBe(deposits.get('deposit:1').depositAddress)
})

test('a BSC task funded from Shield ZEC receives BNB and goes back to Shield as ZEC', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const bsc = fakeBsc()
  const base = bscShield(now)
  const { plans, deposits, withdrawInputs, depositInputs } = base
  // About 1.43 BNB per ZEC: zatoshi to wei, never a round amount.
  const bnbFor = zatoshi => BigInt(zatoshi) * 14_300_000_007n
  const zecBalance = { value: '5000000' }
  const shield = {
    ...base.shield,
    refreshBalances: async () => [
      { tokenId: BNB.protocolAssetId, available: '0' },
      { tokenId: SHIELD_ZEC.protocolAssetId, available: zecBalance.value }
    ],
    preview: async input => {
      withdrawInputs.push(input)
      const out = bnbFor(input.source.amountRaw)
      return {
        amountOutRaw: out.toString(),
        minimumOutputRaw: ((out * 99n) / 100n).toString(),
        expiresAt: now.value + 600_000
      }
    }
  }
  const runner = service({ tasks, bsc, now, shield })

  await expect(runner.checkShieldFunding(SCOPE, 'bnb', '3000000', 'zec')).resolves.toEqual({
    enough: true
  })
  await expect(runner.checkShieldFunding(SCOPE, 'bnb', '6000000', 'zec')).resolves.toEqual({
    enough: false
  })
  zecBalance.value = '2000000'
  await expect(
    runner.createReview({
      legCount: 2,
      principal: 'bnb',
      source: 'zec',
      totalRaw: '3000000',
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100
    })
  ).rejects.toThrow('Shield does not hold enough ZEC for this round')
  zecBalance.value = '5000000'

  const review = await runner.createReview({
    legCount: 2,
    principal: 'bnb',
    source: 'zec',
    totalRaw: '3000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  const loopId = review.loop.loopId
  expect(review.loop.shieldAsset).toEqual(SHIELD_ZEC)
  expect(review.loop.principal).toEqual(BNB)
  // The ZEC split adds up to the total asked for, and each leg expects BNB for its share.
  const principals = review.loop.legs.map(leg => leg.deliveries[0])
  expect(principals.reduce((sum, item) => sum + BigInt(item.amountRaw), 0n)).toBe(3_000_000n)
  for (const item of principals) {
    expect(item.expectedOutputRaw).toBe(bnbFor(item.amountRaw).toString())
  }
  // Shield pays ZEC on Zcash and the task address receives BNB on BSC.
  for (const input of withdrawInputs) {
    expect(input.source).toMatchObject({
      chainId: ZCASH,
      assetId: SHIELD_ZEC.assetId,
      protocolAssetId: SHIELD_ZEC.protocolAssetId
    })
    expect(input.destination).toEqual({
      chainId: BSC,
      chainName: BNB.chainName,
      assetId: BNB.assetId,
      protocolAssetId: BNB.protocolAssetId
    })
  }
  // Older loops and other tasks keep their friction; this one moves two coins and has none.
  expect(review.friction).toBe(null)

  withdrawInputs.length = 0
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  let loop = (await runner.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['submitted', 'submitted'])
  expect(withdrawInputs.map(input => input.source.chainId)).toEqual([ZCASH, ZCASH])
  expect(withdrawInputs.map(input => input.source.amountRaw).sort()).toEqual(
    principals.map(item => item.amountRaw).sort()
  )

  for (const leg of loop.legs) {
    const planId = leg.deliveries[0].attempts.at(-1).fundingPlanId
    const block = bsc.setBalance(leg.address, BigInt(leg.deliveries[0].expectedOutputRaw))
    const hash = evmHash(`payout:${leg.legIndex}`)
    bsc.state.receipts.set(hash, { status: 'success', blockNumber: block, feeRaw: '0' })
    Object.assign(plans.get(planId), { phase: 'ready', withdraws: [{ transactionHash: hash }] })
  }
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['arrived', 'arrived'])

  // The return deposits the BNB into Shield, landing there as ZEC.
  await runner.endTask(loopId)
  for (let pass = 0; pass < 6 && depositInputs.length === 0; pass += 1) await runner.tick()
  expect(depositInputs[0]).toMatchObject({
    source: { chainId: BSC, protocolAssetId: BNB.protocolAssetId },
    destination: { assetId: SHIELD_ZEC.assetId, protocolAssetId: SHIELD_ZEC.protocolAssetId }
  })
  expect(deposits.size).toBeGreaterThan(0)
})

test('a Shield balance short of the round is a refusal the page can show', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const { shield } = bscShield(now)
  const runner = service({
    tasks,
    bsc: fakeBsc(),
    now,
    shield: {
      ...shield,
      refreshBalances: async () => [{ tokenId: BNB.protocolAssetId, available: '5000000000000000' }]
    }
  })
  const review = runner.createReview({
    legCount: 2,
    principal: 'bnb',
    totalRaw: '6000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  await expect(review).rejects.toBeInstanceOf(TaskRefusedError)
  // It names no amount, which with the total asked for would give away the balance.
  await expect(review).rejects.toThrow('Shield does not hold enough BNB for this round')
  expect(tasks.created).toEqual([])
  // The page can ask first, with the session Shield already has: never signing.
  const authorized = []
  const checker = service({
    tasks,
    bsc: fakeBsc(),
    now,
    shield: {
      ...shield,
      refreshBalances: async (scope, authorize) => {
        authorized.push(authorize)
        return [{ tokenId: BNB.protocolAssetId, available: '5000000000000000' }]
      }
    }
  })
  await expect(checker.checkShieldFunding(SCOPE, 'bnb', '6000000000000000')).resolves.toEqual({
    enough: false
  })
  await expect(checker.checkShieldFunding(SCOPE, 'bnb', '5000000000000000')).resolves.toEqual({
    enough: true
  })
  expect(authorized).toEqual([false, false])
})

test('BSC task addresses count in BNB and are not valued at the SOL price', () => {
  const loop = approveTaskFundingLoop(
    createTaskFundingLoop({
      scope: SCOPE,
      taskSequence: 3,
      evmChainId: BSC,
      principal: BNB,
      gas: null,
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100,
      legs: [
        {
          legIndex: 0,
          address: evmAddress('bsc-overview'),
          deliveries: [
            {
              kind: 'principal',
              amountRaw: '10000000000000000',
              expectedOutputRaw: '9900000000000000',
              minimumOutputRaw: '9800000000000000'
            }
          ]
        }
      ],
      loopId: 'loop:bsc-overview',
      reviewFingerprint: 'c'.repeat(64),
      reviewExpiresAt: 10_000,
      now: 1_000
    }),
    () => 2_000,
    2_000
  )
  const task = buildTaskWalletTask({
    loop,
    task: undefined,
    holdings: new Map([[0, { lamports: '9900000000000000', tokens: [] }]]),
    tokenInfo: new Map(),
    now: 2_000
  })
  assert.equal(task.chain, 'bsc')
  assert.equal(task.nativeSymbol, 'BNB')
  assert.equal(task.nativeDecimals, 18)
  const value = taskWalletsUsd({ solUsdPrice: '150', tasks: [task] })
  assert.deepEqual(value, { usd: 0, partial: true, holding: true })
  // With BNB's price from the wallet's feed, the BNB counts in full.
  const priced = taskWalletsUsd({ solUsdPrice: '150', tasks: [task] }, { bnbUsd: '600' })
  assert.equal(priced.partial, false)
  assert.ok(Math.abs(priced.usd - 5.94) < 1e-9)
})

async function fundedBscLeg({ tokenInfo, account } = {}) {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const runner = service({ tasks, bsc, now, shield: shieldFake.shield, tokenInfo, account })
  const review = await runner.createReview({
    legCount: 1,
    principal: 'bnb',
    totalRaw: '20000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  const loopId = review.loop.loopId
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  const leg = (await runner.get(loopId)).loop.legs[0]
  const block = bsc.setBalance(leg.address, 19_000_000_000_000_000n)
  const hash = evmHash('payout')
  bsc.state.receipts.set(hash, { status: 'success', blockNumber: block, feeRaw: '0' })
  Object.assign(shieldFake.plans.get(leg.deliveries[0].attempts.at(-1).fundingPlanId), {
    phase: 'ready',
    withdraws: [{ transactionHash: hash }]
  })
  await runner.tick()
  expect((await runner.get(loopId)).loop.legs[0].deliveries[0].state).toBe('arrived')
  // Lands the leg's in-flight transaction with the given chain changes, then lets the loop see it.
  const mine = async changes => {
    const pending = (await runner.get(loopId)).loop.legs[0].pending
    changes?.()
    const at = bsc.setBalance(leg.address, bsc.state.balances.get(leg.address))
    bsc.state.receipts.set(pending.signature, { status: 'success', blockNumber: at, feeRaw: '1' })
    await runner.tick()
    const after = (await runner.get(loopId)).loop.legs[0]
    expect(after.pending?.signature).not.toBe(pending.signature)
    expect(after.transactions.at(-1)).toMatchObject({
      signature: pending.signature,
      outcome: 'confirmed'
    })
    return pending
  }
  return { now, tasks, bsc, runner, loopId, leg, shieldFake, mine }
}

function decoded(signed) {
  return decodeFunctionData({ abi: FOUR_MEME_ABI, data: signed.transaction.input })
}

test('a task acts only while its own chain is enabled on the account', async () => {
  // BSC alone is enabled: a BSC task is funded from Shield and trades, a Solana round is refused.
  const account = { families: ['evm'] }
  const { bsc, runner, loopId } = await fundedBscLeg({ account })
  const token = evmAddress('chain-token')
  bsc.state.tokens.set(token, {})
  const buy = () =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: null,
      outputMint: token,
      amountIn: '1000000000000',
      slippageBps: 100
    })
  await expect(buy()).resolves.toMatchObject({ router: 'four.meme' })
  await expect(
    runner.createReview({
      legCount: 1,
      principal: 'sol',
      totalRaw: '20000000',
      release: { mode: 'immediate', windowMs: 0 },
      slippageBps: 100
    })
  ).rejects.toThrow('Select a recovery phrase account with Solana enabled')

  // Solana alone is enabled: the BSC task neither trades nor moves, and says why.
  account.families = ['solana']
  const signed = bsc.state.signed.length
  await expect(buy()).rejects.toThrow('Select a recovery phrase account with BSC enabled')
  await runner.tick()
  expect((await runner.get(loopId)).notice).toBe(
    'Select a recovery phrase account with BSC enabled'
  )
  await expect(runner.endTask(loopId)).rejects.toThrow('with BSC enabled')
  expect(bsc.state.signed.length).toBe(signed)
})

test('a BSC task leg buys and sells four.meme tokens it plans and checks itself', async () => {
  const { bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const curve = evmAddress('curve-token')
  const graduated = evmAddress('graduated-token')
  bsc.state.tokens.set(curve, {})
  bsc.state.tokens.set(graduated, { graduated: true })
  bsc.state.tokens.set(evmAddress('busd-token'), { quote: evmAddress('busd') })
  const trade = (side, token, amountIn) =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: side === 'sell' ? token : null,
      outputMint: side === 'buy' ? token : null,
      amountIn,
      slippageBps: 100
    })

  // On the curve: four.meme takes whole gwei only, and the minimum allows 1% slippage.
  const bought = await trade('buy', curve, '10000000123')
  expect(bought).toMatchObject({ router: 'four.meme', outAmount: '10000000000000' })
  let signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({
    to: FOUR_MEME_BSC.tokenManager2,
    value: '10000000000'
  })
  expect(decoded(signed)).toMatchObject({
    functionName: 'buyTokenAMAP',
    args: [expect.stringMatching(/^0x/i), 10_000_000_000n, 9_900_000_000_000n]
  })
  expect(signed.transaction.gasLimit).toBe('375000')
  let current = (await runner.get(loopId)).loop.legs[0]
  expect(current.pending).toMatchObject({ kind: 'trade', outputMint: curve })
  expect(current.heldTokens).toEqual([curve])
  await expect(trade('buy', curve, '10000000000')).rejects.toThrow('still waiting')
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 10_000_000_000_000n))

  // Selling first lets four.meme take the token; the sale itself follows once that lands.
  const approval = await trade('sell', curve, '10000000000000')
  expect(approval).toMatchObject({ approval: true, outAmount: '0' })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: curve, value: '0' })
  expect(decoded(signed)).toMatchObject({
    functionName: 'approve',
    args: [expect.stringMatching(/^0x5c95/i), 2n ** 256n - 1n]
  })
  await mine(() =>
    bsc.state.allowances.set(
      `${curve}:${leg.address}:${FOUR_MEME_BSC.tokenManager2}`,
      2n ** 256n - 1n
    )
  )
  const sold = await trade('sell', curve, '10000000000000')
  expect(sold.approval).toBeUndefined()
  expect(decoded(bsc.state.signed.at(-1))).toMatchObject({
    functionName: 'sellToken',
    // minFunds bounds the proceeds before four.meme's fee.
    args: [0n, expect.stringMatching(/^0x/i), 10_000_000_000_000n, 9_900_000_000n]
  })
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 0n))

  // Graduated: PancakeSwap V2 against WBNB, paid out to the leg itself.
  const pancake = await trade('buy', graduated, '5000000000000000')
  expect(pancake.router).toBe('pancakeswap-v2')
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.to).toBe(FOUR_MEME_BSC.pancakeRouter)
  const swap = decoded(signed)
  expect(swap.functionName).toBe('swapExactETHForTokensSupportingFeeOnTransferTokens')
  expect(swap.args[2].toLowerCase()).toBe(leg.address)
  expect(swap.args[1].map(address => address.toLowerCase())).toEqual([
    FOUR_MEME_BSC.wbnb,
    graduated
  ])
  await mine(() =>
    bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 2_500_000_000_000_000_000n)
  )
  expect((await runner.get(loopId)).loop.legs[0].heldTokens).toEqual([curve, graduated])

  // A whole 18-decimal token position is far beyond u64 and still sells, approval first.
  bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 2_500_000_000_000_000_000_000n)
  bsc.state.allowances.set(
    `${graduated}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
    2n ** 256n - 1n
  )
  const whole = await trade('sell', graduated, '2500000000000000000000')
  expect(whole).toMatchObject({ router: 'pancakeswap-v2', outAmount: '5000000000000000000' })
  await mine(() => bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 0n))

  // Unsupported tokens and failing simulations stop before anything is signed.
  const signedBefore = bsc.state.signed.length
  await expect(trade('buy', evmAddress('busd-token'), '1000000000')).rejects.toThrow(
    'priced in BNB, USDT or ZEC'
  )
  await expect(trade('buy', evmAddress('not-four-meme'), '1000000000')).rejects.toThrow(
    'four.meme and Flap tokens only'
  )
  await expect(trade('buy', FOUR_MEME_BSC.wbnb, '1000000000')).rejects.toThrow('Token address')
  await expect(trade('buy', curve, '30000000000000000')).rejects.toThrow('enough BNB')
  bsc.state.revertAll = true
  await expect(trade('buy', curve, '1000000000')).rejects.toThrow('would fail on chain')
  bsc.state.revertAll = false
  bsc.state.tamperCalldata = '0x'
  await expect(trade('buy', curve, '1000000000')).rejects.toThrow('planned transaction')
  bsc.state.tamperCalldata = undefined
  expect(bsc.state.signed.length).toBe(signedBefore)
})

test('a ZEC task swaps its BNB into bnbZEC, trades Flap tokens priced in ZEC, and swaps back before it returns', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const runner = service({ tasks, bsc, now, shield: shieldFake.shield })
  const review = await runner.createReview({
    legCount: 1,
    principal: 'bnb',
    totalRaw: '20000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100,
    evmPay: 'zec'
  })
  expect(review.loop.evmPay).toBe('zec')
  const loopId = review.loop.loopId
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  const leg = (await runner.get(loopId)).loop.legs[0]
  const max = 2n ** 256n - 1n
  const zecOf = () => bsc.state.tokenBalances.get(`${ZEC}:${leg.address}`) ?? 0n
  const mine = async changes => {
    const pending = (await runner.get(loopId)).loop.legs[0].pending
    changes?.()
    const at = bsc.setBalance(leg.address, bsc.state.balances.get(leg.address))
    bsc.state.receipts.set(pending.signature, { status: 'success', blockNumber: at, feeRaw: '1' })
    await runner.tick()
    return pending
  }
  const trade = (side, token, amountIn) =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: side === 'sell' ? token : null,
      outputMint: side === 'buy' ? token : null,
      amountIn,
      slippageBps: 100
    })
  const flap = evmAddress('flap-zec-token')
  bsc.state.tokens.set(flap, { flap: true, quote: ZEC })

  // The funding arrives in BNB; the leg swaps all but its gas into bnbZEC at once.
  const block = bsc.setBalance(leg.address, 19_000_000_000_000_000n)
  bsc.state.receipts.set(evmHash('payout'), { status: 'success', blockNumber: block, feeRaw: '0' })
  Object.assign(shieldFake.plans.get(leg.deliveries[0].attempts.at(-1).fundingPlanId), {
    phase: 'ready',
    withdraws: [{ transactionHash: evmHash('payout') }]
  })
  await expect(trade('buy', flap, '1000000000000000')).rejects.toThrow('Funds have not reached')
  await runner.tick()
  let signed = bsc.state.signed.at(-1)
  // It keeps 4.4 million gas at 0.1 gwei: its approvals, trades and return, and this swap.
  const swapped = 19_000_000_000_000_000n - 440_000_000_000_000n
  expect(signed.transaction).toMatchObject({
    to: FOUR_MEME_BSC.pancakeV3Router,
    value: swapped.toString()
  })
  const purchase = decoded(signed)
  expect(purchase.functionName).toBe('exactInputSingle')
  expect(purchase.args[0]).toMatchObject({ fee: 2500, amountIn: swapped })
  expect(purchase.args[0].recipient.toLowerCase()).toBe(leg.address)
  expect(purchase.args[0].tokenOut.toLowerCase()).toBe(ZEC)
  expect((await runner.get(loopId)).loop.legs[0].pending.kind).toBe('zec-swap')
  await expect(trade('buy', flap, '1000000000000000')).rejects.toThrow('still waiting')

  // Then it approves four.meme, 4Gacha, Flap, PancakeSwap V2 and V3 for its bnbZEC, one a pass, and is ready.
  await mine(() => {
    bsc.state.balances.set(leg.address, 19_000_000_000_000_000n - swapped)
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecForBnb(swapped))
  })
  const spenders = [
    FOUR_MEME_BSC.tokenManager2,
    FOUR_MEME_BSC.gacha,
    FOUR_MEME_BSC.flapPortal,
    FOUR_MEME_BSC.pancakeRouter,
    FOUR_MEME_BSC.pancakeV3Router
  ]
  for (const spender of spenders) {
    expect((await runner.get(loopId)).zecReady).toEqual([])
    await expect(trade('buy', flap, '1000000000000000')).rejects.toThrow(
      /still waiting|still swapping its BNB into ZEC/
    )
    signed = bsc.state.signed.at(-1)
    expect(signed.transaction.to).toBe(ZEC)
    const approval = decoded(signed)
    expect(approval.functionName).toBe('approve')
    expect(approval.args.map(String).map(arg => arg.toLowerCase())).toEqual([spender, String(max)])
    await mine(() => bsc.state.allowances.set(`${ZEC}:${leg.address}:${spender}`, max))
  }
  expect((await runner.get(loopId)).zecReady).toEqual([0])

  // Buys spend bnbZEC on Flap's Portal and carry no BNB.
  const zecSpent = 2_000_000_000_000_000n
  const bought = await trade('buy', flap, zecSpent.toString())
  expect(bought).toMatchObject({ router: 'flap', outAmount: (zecSpent * 1000n).toString() })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.flapPortal, value: '0' })
  const buy = decoded(signed)
  expect(buy.functionName).toBe('swapExactInput')
  expect(buy.args[0]).toMatchObject({
    inputAmount: zecSpent,
    minOutputAmount: (zecSpent * 1000n * 99n) / 100n,
    permitData: '0x'
  })
  expect(buy.args[0].inputToken.toLowerCase()).toBe(ZEC)
  expect((await runner.get(loopId)).loop.legs[0].heldTokens).toEqual([flap])
  await mine(() => {
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() - zecSpent)
    bsc.state.tokenBalances.set(`${flap}:${leg.address}`, zecSpent * 1000n)
  })

  // 4Gacha's curve takes and pays bnbZEC too, and no BNB either way.
  const gacha = evmAddress('gacha-zec-token')
  bsc.state.tokens.set(gacha, { gacha: true, quote: ZEC })
  await expect(trade('buy', gacha, zecSpent.toString())).resolves.toMatchObject({
    router: 'four.meme',
    outAmount: (zecSpent * 1000n).toString()
  })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.gacha, value: '0' })
  expect(decodedGachaBuy(signed).slice(1, 3)).toEqual([zecSpent, (zecSpent * 1000n * 99n) / 100n])
  await mine(() => {
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() - zecSpent)
    bsc.state.tokenBalances.set(`${gacha}:${leg.address}`, zecSpent * 1000n)
    bsc.state.allowances.set(`${gacha}:${leg.address}:${FOUR_MEME_BSC.gacha}`, max)
  })
  await expect(trade('sell', gacha, (zecSpent * 1000n).toString())).resolves.toMatchObject({
    outAmount: zecSpent.toString()
  })
  expect(decoded(bsc.state.signed.at(-1)).args[3]).toBe(0n)
  await mine(() => {
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() + zecSpent)
    bsc.state.tokenBalances.set(`${gacha}:${leg.address}`, 0n)
  })

  // So does TokenManager2's curve; the return sells what is left of it.
  const fourMeme = evmAddress('four-meme-zec-token')
  bsc.state.tokens.set(fourMeme, { quote: ZEC })
  await expect(trade('buy', fourMeme, zecSpent.toString())).resolves.toMatchObject({
    router: 'four.meme',
    outAmount: (zecSpent * 1000n).toString()
  })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.tokenManager2, value: '0' })
  expect(decoded(signed).args.slice(1)).toEqual([zecSpent, (zecSpent * 1000n * 99n) / 100n])
  await mine(() => {
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() - zecSpent)
    bsc.state.tokenBalances.set(`${fourMeme}:${leg.address}`, zecSpent * 1000n)
    bsc.state.allowances.set(`${fourMeme}:${leg.address}:${FOUR_MEME_BSC.tokenManager2}`, max)
  })

  // A ZEC task buys only tokens priced in ZEC.
  const curve = evmAddress('bnb-curve-token')
  bsc.state.tokens.set(curve, {})
  await expect(trade('buy', curve, '1000000000000000')).rejects.toThrow(
    'A ZEC task trades only tokens priced in ZEC'
  )

  // Its return sells the token for bnbZEC first, approving Flap for it, then swaps the bnbZEC
  // back to BNB, which the router unwraps to the leg, and sweeps.
  await runner.endTask(loopId)
  now.value += 10 * 60_000
  await runner.tick()
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.to).toBe(flap)
  const flapApproval = decoded(signed)
  expect(flapApproval.functionName).toBe('approve')
  expect(flapApproval.args[0].toLowerCase()).toBe(FOUR_MEME_BSC.flapPortal)
  await mine(() =>
    bsc.state.allowances.set(`${flap}:${leg.address}:${FOUR_MEME_BSC.flapPortal}`, max)
  )
  signed = bsc.state.signed.at(-1)
  const sale = decoded(signed)
  expect(sale.functionName).toBe('swapExactInput')
  expect(sale.args[0].outputToken.toLowerCase()).toBe(ZEC)
  await mine(() => {
    bsc.state.tokenBalances.set(`${flap}:${leg.address}`, 0n)
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() + zecSpent)
  })
  const fourMemeSale = decoded(bsc.state.signed.at(-1))
  expect(fourMemeSale.functionName).toBe('sellToken')
  // The minimum is before four.meme's fee.
  expect(fourMemeSale.args.slice(2)).toEqual([zecSpent * 1000n, (zecSpent * 99n) / 100n])
  await mine(() => {
    bsc.state.tokenBalances.set(`${fourMeme}:${leg.address}`, 0n)
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, zecOf() + (zecSpent * 99n) / 100n)
  })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.pancakeV3Router, value: '0' })
  const back = decoded(signed)
  expect(back.functionName).toBe('multicall')
  const [swapBack, unwrap] = back.args[0].map(item =>
    decodeFunctionData({ abi: FOUR_MEME_ABI, data: item })
  )
  expect(swapBack.args[0]).toMatchObject({ amountIn: zecOf(), fee: 2500 })
  expect(swapBack.args[0].recipient.toLowerCase()).toBe(FOUR_MEME_BSC.pancakeV3Router)
  expect(swapBack.args[0].tokenOut.toLowerCase()).toBe(FOUR_MEME_BSC.wbnb)
  expect(unwrap.functionName).toBe('unwrapWETH9')
  expect(unwrap.args[1].toLowerCase()).toBe(leg.address)
  const zecBack = zecOf()
  await mine(() => {
    bsc.state.tokenBalances.set(`${ZEC}:${leg.address}`, 0n)
    bsc.state.balances.set(leg.address, bsc.state.balances.get(leg.address) + bnbForZec(zecBack))
  })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.input).toBe('0x')
  expect(signed.transaction.to).toBe(shieldFake.deposits.get('deposit:0').depositAddress)
})

test('the task list sends nothing about a BSC task to Jupiter, so its tokens show no price', async () => {
  const jupiter = []
  const tokenInfo = createJupiterTokenInfoReader({
    fetchImpl: async url => {
      jupiter.push(String(url))
      return new Response('[]', { status: 200 })
    }
  })
  const { bsc, runner, leg, mine } = await fundedBscLeg({ tokenInfo })
  const curve = evmAddress('curve-token')
  bsc.state.tokens.set(curve, {})
  await runner.trade({
    taskSequence: 9,
    legIndex: 0,
    inputMint: null,
    outputMint: curve,
    amountIn: '10000000000',
    slippageBps: 100
  })
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 10_000_000_000_000n))

  const overview = await runner.wallets()
  expect(jupiter).toEqual([])
  expect(overview.tasks[0].legs[0].tokens).toEqual([
    expect.objectContaining({ mint: curve, amountRaw: '10000000000000', usdPrice: null })
  ])
  // BNB is priced from the wallet's own feed; the token is not, so the total is partial.
  expect(taskWalletsUsd(overview, { bnbUsd: '600' })).toMatchObject({ partial: true })
})

test('a BSC task leg sells its tokens back to BNB before it returns to Shield', async () => {
  const { bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const graduated = evmAddress('graduated-token')
  const dust = evmAddress('dust-token')
  bsc.state.tokens.set(graduated, { graduated: true })
  bsc.state.tokens.set(dust, {})
  for (const token of [dust, graduated]) {
    await runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: null,
      outputMint: token,
      amountIn: '1000000000000',
      slippageBps: 100
    })
    await mine()
  }
  // A balance the curve cannot sell is left behind; a real one is sold back first.
  bsc.state.tokenBalances.set(`${dust}:${leg.address}`, 999_999_999n)
  bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 500_000_000_000_000n)

  await runner.endTask(loopId)
  await runner.tick()
  let signed = bsc.state.signed.at(-1)
  expect(decoded(signed)).toMatchObject({
    functionName: 'approve',
    args: [expect.stringMatching(/^0x10ed/i), 2n ** 256n - 1n]
  })
  expect((await runner.get(loopId)).loop.legs[0].pending.kind).toBe('approve')
  await mine(() =>
    bsc.state.allowances.set(
      `${graduated}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
      2n ** 256n - 1n
    )
  )
  signed = bsc.state.signed.at(-1)
  expect(decoded(signed).functionName).toBe('swapExactTokensForETHSupportingFeeOnTransferTokens')
  expect((await runner.get(loopId)).loop.legs[0].pending.kind).toBe('swap-back')
  await mine(() => bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 0n))

  // With only dust left, the whole BNB balance goes to Shield.
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ gasLimit: '21000', input: '0x' })
  expect((await runner.get(loopId)).loop.legs[0].pending.kind).toBe('sweep')
})

test('a sale’s approval goes out only while that sale could: a trade’s stops once the return starts', async () => {
  const { now, bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const token = evmAddress('approval-token')
  bsc.state.tokens.set(token, { graduated: true })
  await runner.trade({
    taskSequence: 9,
    legIndex: 0,
    inputMint: null,
    outputMint: token,
    amountIn: '1000000000000',
    slippageBps: 100
  })
  await mine(() => bsc.state.tokenBalances.set(`${token}:${leg.address}`, 500_000_000_000_000n))

  // The return starts while a sale is being planned. That sale first needs an approval.
  const simulate = bsc.port.simulate
  let planning
  const planned = new Promise(resolve => {
    planning = resolve
  })
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  bsc.port.simulate = async input => {
    planning()
    await gate
    return simulate(input)
  }
  const selling = runner.trade({
    taskSequence: 9,
    legIndex: 0,
    inputMint: token,
    outputMint: null,
    amountIn: '500000000000000',
    slippageBps: 100
  })
  await planned
  await runner.options.store.update(loopId, current => startTaskFundingUnwind(current, now.value))
  bsc.port.simulate = simulate
  const broadcasts = bsc.state.broadcasts.length
  release()
  await expect(selling).rejects.toThrow('cannot send this transaction now')
  expect((await runner.get(loopId)).loop.legs[0].pending).toBeUndefined()
  expect(bsc.state.broadcasts.length).toBe(broadcasts)

  // The return's own sale needs the same approval, and that one goes out.
  await runner.tick()
  expect((await runner.get(loopId)).loop.legs[0].pending).toMatchObject({
    kind: 'approve',
    mint: token
  })
  expect(decoded(bsc.state.signed.at(-1))).toMatchObject({ functionName: 'approve' })
  expect(bsc.state.broadcasts.length).toBe(broadcasts + 1)
})

test('a BSC task leg trades USDT-priced four.meme tokens with BNB, through USDT', async () => {
  const { bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const curve = evmAddress('usdt-curve-token')
  const graduated = evmAddress('usdt-graduated-token')
  const nearlyFull = evmAddress('usdt-nearly-full-token')
  bsc.state.tokens.set(curve, { quote: USDT })
  bsc.state.tokens.set(graduated, { quote: USDT, graduated: true })
  // 0.001 BNB is 0.45 USDT, and this curve takes only that much more.
  bsc.state.tokens.set(nearlyFull, { quote: USDT, curveLeft: 450_000_000_000_000n })
  const trade = (side, token, amountIn) =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: side === 'sell' ? token : null,
      outputMint: side === 'buy' ? token : null,
      amountIn,
      slippageBps: 100
    })

  // On the curve, four.meme's helper swaps the BNB into USDT and buys for the leg itself. The
  // wallet prices 0.001 BNB at 0.45 USDT on PancakeSwap, which the curve turns into tokens.
  const bought = await trade('buy', curve, '1000000000000000')
  expect(bought).toMatchObject({ router: 'four.meme', outAmount: '450000000000000000000' })
  let signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({
    to: FOUR_MEME_BSC.helper3,
    value: '1000000000000000'
  })
  const buy = decoded(signed)
  expect(buy.functionName).toBe('buyWithEth')
  expect(buy.args[1].toLowerCase()).toBe(curve)
  expect(buy.args[2].toLowerCase()).toBe(leg.address)
  // origin, funds equal to the BNB sent, and at least 99% of the quoted tokens.
  expect([buy.args[0], buy.args[3], buy.args[4]]).toEqual([
    0n,
    1_000_000_000_000_000n,
    445_500_000_000_000_000_000n
  ])
  expect((await runner.get(loopId)).loop.legs[0].heldTokens).toEqual([curve])
  await mine(() =>
    bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 450_000_000_000_000_000_000n)
  )

  // The helper sells through TokenManager2, so that is what the token is approved for.
  const approval = await trade('sell', curve, '450000000000000000123')
  expect(approval).toMatchObject({ approval: true })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.to).toBe(curve)
  expect(decoded(signed)).toMatchObject({
    functionName: 'approve',
    args: [expect.stringMatching(/^0x5c95/i), 2n ** 256n - 1n]
  })
  await mine(() =>
    bsc.state.allowances.set(
      `${curve}:${leg.address}:${FOUR_MEME_BSC.tokenManager2}`,
      2n ** 256n - 1n
    )
  )
  // 0.45 USDT less four.meme's 1% is 0.4455 USDT, which PancakeSwap prices at 0.00099 BNB; the
  // helper checks the minimum against the BNB the leg receives.
  const sold = await trade('sell', curve, '450000000000000000123')
  expect(sold).toMatchObject({ outAmount: '990000000000000', minAmountOut: '980100000000000' })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.helper3, value: '0' })
  const sale = decoded(signed)
  expect(sale.functionName).toBe('sellForEth')
  expect(sale.args[1].toLowerCase()).toBe(curve)
  // Whole gwei, no third-party fee.
  expect([sale.args[0], sale.args[2], sale.args[3], sale.args[4], sale.args[5]]).toEqual([
    0n,
    450_000_000_000_000_000_000n,
    980_100_000_000_000n,
    0n,
    ZERO
  ])
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 0n))

  // Graduated: PancakeSwap V2 through USDT, both ways.
  const pancake = await trade('buy', graduated, '1000000000000000')
  expect(pancake).toMatchObject({ router: 'pancakeswap-v2', outAmount: '1350000000000000000' })
  let swap = decoded(bsc.state.signed.at(-1))
  expect(swap.functionName).toBe('swapExactETHForTokensSupportingFeeOnTransferTokens')
  expect(swap.args[1].map(address => address.toLowerCase())).toEqual([
    FOUR_MEME_BSC.wbnb,
    USDT,
    graduated
  ])
  expect(swap.args[2].toLowerCase()).toBe(leg.address)
  await mine(() =>
    bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 1_350_000_000_000_000_000n)
  )
  bsc.state.allowances.set(
    `${graduated}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
    2n ** 256n - 1n
  )
  await trade('sell', graduated, '1350000000000000000')
  swap = decoded(bsc.state.signed.at(-1))
  expect(swap.functionName).toBe('swapExactTokensForETHSupportingFeeOnTransferTokens')
  expect(swap.args[2].map(address => address.toLowerCase())).toEqual([
    graduated,
    USDT,
    FOUR_MEME_BSC.wbnb
  ])
  expect(swap.args[3].toLowerCase()).toBe(leg.address)
  await mine(() => bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, 0n))

  // A buy the curve cannot take whole would come back partly in USDT, so it is refused unsigned,
  // as is USDT itself.
  const signedBefore = bsc.state.signed.length
  await expect(trade('buy', nearlyFull, '1000000000000000')).rejects.toThrow(
    'less left on this curve'
  )
  await expect(trade('buy', USDT, '1000000000000000')).rejects.toThrow('Token address')
  expect(bsc.state.signed.length).toBe(signedBefore)
})

test('a BSC return sells USDT four.meme refunded back to BNB, leaving less than a cent', async () => {
  const { bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const holdings = async () =>
    (await runner.legHoldings((await runner.get(loopId)).loop, leg.address)).tokens
  // A curve that filled up refunded half a USDT to the leg.
  bsc.state.tokenBalances.set(`${USDT}:${leg.address}`, 500_000_000_000_000_000n)
  expect(await holdings()).toEqual([{ mint: USDT, amountRaw: '500000000000000000', decimals: 18 }])

  await runner.endTask(loopId)
  await runner.tick()
  let signed = bsc.state.signed.at(-1)
  expect(signed.transaction.to).toBe(USDT)
  expect(decoded(signed)).toMatchObject({
    functionName: 'approve',
    args: [expect.stringMatching(/^0x10ed/i), 2n ** 256n - 1n]
  })
  await mine(() =>
    bsc.state.allowances.set(
      `${USDT}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
      2n ** 256n - 1n
    )
  )
  signed = bsc.state.signed.at(-1)
  const sale = decoded(signed)
  expect(sale.functionName).toBe('swapExactTokensForETHSupportingFeeOnTransferTokens')
  expect(sale.args[2].map(address => address.toLowerCase())).toEqual([USDT, FOUR_MEME_BSC.wbnb])
  expect(sale.args[3].toLowerCase()).toBe(leg.address)
  expect((await runner.get(loopId)).loop.legs[0].pending).toMatchObject({
    kind: 'swap-back',
    mint: USDT
  })

  // What is left is under a cent: not worth a sale, so the BNB goes to Shield.
  await mine(() => bsc.state.tokenBalances.set(`${USDT}:${leg.address}`, 9_999_999_999_999_999n))
  expect(bsc.state.signed.at(-1).transaction).toMatchObject({ gasLimit: '21000', input: '0x' })
  expect((await runner.get(loopId)).loop.legs[0].pending.kind).toBe('sweep')
  expect(await holdings()).toEqual([])
})

async function fundedBscLegs(count, wait) {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(count)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const runner = service({ tasks, bsc, now, wait, shield: shieldFake.shield })
  const review = await runner.createReview({
    legCount: count,
    principal: 'bnb',
    totalRaw: '40000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  const loopId = review.loop.loopId
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  for (const leg of (await runner.get(loopId)).loop.legs) {
    const block = bsc.setBalance(leg.address, 19_000_000_000_000_000n)
    const hash = evmHash(`payout:${leg.legIndex}`)
    bsc.state.receipts.set(hash, { status: 'success', blockNumber: block, feeRaw: '0' })
    Object.assign(shieldFake.plans.get(leg.deliveries[0].attempts.at(-1).fundingPlanId), {
      phase: 'ready',
      withdraws: [{ transactionHash: hash }]
    })
  }
  await runner.tick()
  const legs = (await runner.get(loopId)).loop.legs
  expect(legs.map(leg => leg.deliveries[0].state)).toEqual(legs.map(() => 'arrived'))
  // Lands one leg's in-flight transaction with the given chain changes, then lets the loop see it.
  const mine = async (legIndex, changes) => {
    const leg = (await runner.get(loopId)).loop.legs.find(item => item.legIndex === legIndex)
    changes?.()
    const at = bsc.setBalance(leg.address, bsc.state.balances.get(leg.address))
    bsc.state.receipts.set(leg.pending.signature, {
      status: 'success',
      blockNumber: at,
      feeRaw: '1'
    })
    await runner.tick()
  }
  return { now, tasks, bsc, runner, loopId, legs, mine }
}

test('a BSC return sells back on several task addresses at once and keeps their sweeps a gap apart', async () => {
  const { now, tasks, bsc, runner, loopId, legs, mine } = await fundedBscLegs(2)
  const token = evmAddress('graduated-token')
  const allow = leg =>
    bsc.state.allowances.set(
      `${token}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
      2n ** 256n - 1n
    )
  const sell = leg => bsc.state.tokenBalances.set(`${token}:${leg.address}`, 0n)
  bsc.state.tokens.set(token, { graduated: true })
  for (const leg of legs) {
    await runner.trade({
      taskSequence: 9,
      legIndex: leg.legIndex,
      inputMint: null,
      outputMint: token,
      amountIn: '1000000000000',
      slippageBps: 100
    })
    await mine(leg.legIndex)
    bsc.state.tokenBalances.set(`${token}:${leg.address}`, 500_000_000_000_000n)
  }
  const signedAt = new Map()
  const sign = bsc.port.sign
  bsc.port.sign = async input => {
    const signed = await sign(input)
    signedAt.set(signed.hash, now.value)
    return signed
  }
  const signedBy = legIndex =>
    bsc.state.signed.filter(item => item.appId === tasks.task.legs[legIndex].appId)
  const loop = async () => (await runner.get(loopId)).loop

  // The wallet stayed locked through both starts, so both legs sell back at once: trades on chain
  // need no gap.
  now.value += 10 * 60_000
  await runner.options.store.update(loopId, current => startTaskFundingUnwind(current, now.value))
  await runner.tick()
  expect((await loop()).legs.map(leg => leg.pending?.kind)).toEqual(['approve', 'approve'])
  await mine(0, () => allow(legs[0]))
  await mine(1, () => allow(legs[1]))
  expect((await loop()).legs.map(leg => leg.pending?.kind)).toEqual(['swap-back', 'swap-back'])
  await mine(0, () => sell(legs[0]))

  // Leg 0 sweeps; leg 1's sale lands meanwhile, and its sweep waits for leg 0's to land.
  await mine(1, () => sell(legs[1]))
  let current = await loop()
  expect(current.legs.map(leg => leg.pending?.kind)).toEqual(['sweep', undefined])
  await mine(0)
  const swept = (await loop()).legs[0].transactions.at(-1)
  expect(swept).toMatchObject({ kind: 'sweep', outcome: 'confirmed' })
  current = await loop()
  expect(current.legs[1].unwindAfter).toBeGreaterThanOrEqual(swept.at + TASK_STEP_GAP_MIN_MS)
  expect(current.legs[1].unwindAfter).toBeLessThan(swept.at + TASK_STEP_GAP_MAX_MS)

  now.value = current.legs[1].unwindAfter
  await runner.tick()
  current = await loop()
  expect(current.legs[1].pending.kind).toBe('sweep')
  const [approval, sale, sweep] = signedBy(1).slice(-3)
  expect([approval, sale, sweep].map(item => item.transaction.input === '0x')).toEqual([
    false,
    false,
    true
  ])
  expect(signedAt.get(sweep.hash)).toBeGreaterThanOrEqual(swept.at + TASK_STEP_GAP_MIN_MS)
})

test('a leg key is never asked to sign a call the wallet did not plan', async () => {
  const { bsc, runner, loopId, tasks } = await fundedBscLeg()
  const loop = (await runner.get(loopId)).loop
  const drain = {
    to: evmAddress('drained-token'),
    value: '0',
    data: encodeFunctionData({
      abi: FOUR_MEME_ABI,
      functionName: 'transfer',
      args: [evmAddress('thief'), 10n]
    })
  }
  await expect(
    runner.sendEvmLegTransaction(loop, tasks.task, loop.legs[0], 'trade', drain, {})
  ).rejects.toThrow('Task addresses only sign')
  expect(bsc.state.signed).toHaveLength(0)
})

function tradeOn(runner) {
  return (side, token, amountIn, slippageBps = 100) =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: side === 'sell' ? token : null,
      outputMint: side === 'buy' ? token : null,
      amountIn,
      slippageBps
    })
}

test('a BSC task leg trades tax tokens with minimums from what the trade delivers', async () => {
  const { bsc, runner, leg, mine } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const curve = evmAddress('tax-curve-token')
  const usdtCurve = evmAddress('tax-usdt-curve-token')
  const graduated = evmAddress('tax-graduated-token')
  bsc.state.tokens.set(curve, { tax: 10n })
  bsc.state.tokens.set(usdtCurve, { quote: USDT, tax: 3n })
  bsc.state.tokens.set(graduated, { graduated: true, tax: 3n })

  // four.meme quotes 10^13 tokens and the leg gets 9 * 10^12 of them after the 10% tax; a
  // minimum from the quote would revert on chain, one from the simulated buy goes through.
  const bought = await trade('buy', curve, '10000000000')
  expect(bought).toMatchObject({ router: 'four.meme', outAmount: '9000000000000' })
  expect(decoded(bsc.state.signed.at(-1))).toMatchObject({
    functionName: 'buyTokenAMAP',
    args: [expect.stringMatching(/^0x/i), 10_000_000_000n, 8_910_000_000_000n]
  })
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 9_000_000_000_000n))
  bsc.state.allowances.set(
    `${curve}:${leg.address}:${FOUR_MEME_BSC.tokenManager2}`,
    2n ** 256n - 1n
  )
  // TokenManager2 checks a sale against its proceeds before fee and tax, which its quote prices;
  // what the leg gets is what the simulated sale paid after both.
  const sold = await trade('sell', curve, '9000000000000')
  expect(sold).toMatchObject({ outAmount: '8019000000', minAmountOut: '7938810000' })
  expect(decoded(bsc.state.signed.at(-1))).toMatchObject({
    functionName: 'sellToken',
    args: [0n, expect.stringMatching(/^0x/i), 9_000_000_000_000n, 8_910_000_000n]
  })
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 0n))

  // Through four.meme's helper both minimums bound what reaches the leg, so both come from the
  // simulation.
  expect(await trade('buy', usdtCurve, '1000000000000000')).toMatchObject({
    outAmount: '436500000000000000000'
  })
  expect(decoded(bsc.state.signed.at(-1)).args[4]).toBe(432_135_000_000_000_000_000n)
  await mine(() =>
    bsc.state.tokenBalances.set(`${usdtCurve}:${leg.address}`, 436_500_000_000_000_000_000n)
  )
  bsc.state.allowances.set(
    `${usdtCurve}:${leg.address}:${FOUR_MEME_BSC.tokenManager2}`,
    2n ** 256n - 1n
  )
  expect(await trade('sell', usdtCurve, '436500000000000000000')).toMatchObject({
    outAmount: '931491000000000'
  })
  expect(decoded(bsc.state.signed.at(-1)).args[3]).toBe(922_176_090_000_000n)
  await mine(() => bsc.state.tokenBalances.set(`${usdtCurve}:${leg.address}`, 0n))

  // So does PancakeSwap's router, which checks what reaches the leg.
  expect(await trade('buy', graduated, '1000000000000000')).toMatchObject({
    router: 'pancakeswap-v2',
    outAmount: '485000000000000000'
  })
  expect(decoded(bsc.state.signed.at(-1)).args[0]).toBe(480_150_000_000_000_000n)
})

test('a BSC task leg buys only tokens it could sell straight back without losing most', async () => {
  const { bsc, runner } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const honeypot = evmAddress('honeypot-token')
  const heavy = evmAddress('heavy-tax-token')
  const steep = evmAddress('steep-tax-token')
  bsc.state.tokens.set(honeypot, { unsellable: true })
  // 20% each way: a round trip returns under 70% of the BNB.
  bsc.state.tokens.set(heavy, { tax: 20n })
  // 15% each way still returns over 70%.
  bsc.state.tokens.set(steep, { tax: 15n })

  // The refusal is the wallet's own wording: what the token answered is not quoted.
  await expect(trade('buy', honeypot, '1000000000000000')).rejects.toMatchObject({
    name: 'EvmTradeRefusedError',
    message:
      'Selling this token right after buying it fails on chain, so the wallet does not buy it'
  })
  await expect(trade('buy', heavy, '1000000000000000')).rejects.toThrow(
    'Selling right after this buy would bring back only 63.3% of the BNB, so the wallet does not buy it'
  )
  expect(bsc.state.signed).toHaveLength(0)
  await expect(trade('buy', steep, '1000000000000000')).resolves.toMatchObject({
    outAmount: '850000000000000000'
  })
  expect(bsc.state.signed).toHaveLength(1)
})

test('a BSC task leg trades 4Gacha tokens on their curve and on PancakeSwap after it', async () => {
  const { bsc, runner, leg, mine } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const curve = evmAddress('gacha-curve-token')
  const usdtCurve = evmAddress('gacha-usdt-curve-token')
  const graduated = evmAddress('gacha-graduated-token')
  bsc.state.tokens.set(curve, { gacha: true })
  bsc.state.tokens.set(usdtCurve, { gacha: true, quote: USDT })
  bsc.state.tokens.set(graduated, { gacha: true, quote: USDT, graduated: true })

  // four.meme's helper does not know them; 4Gacha's contract trades them for the leg itself.
  const bought = await trade('buy', curve, '1000000000000123')
  expect(bought).toMatchObject({ router: 'four.meme', outAmount: '2000000000000246000' })
  let signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.gacha, value: '1000000000000123' })
  expect(decodedGachaBuy(signed)).toEqual([
    expect.stringMatching(new RegExp(`^${curve}$`, 'i')),
    1_000_000_000_000_123n,
    1_980_000_000_000_243_540n,
    0n,
    '0x'
  ])
  await mine(() =>
    bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 2_000_000_000_000_246_000n)
  )
  // Selling lets 4Gacha's contract take the token first, then pays out in BNB.
  const approval = await trade('sell', curve, '2000000000000246000')
  expect(approval).toMatchObject({ approval: true })
  expect(decoded(bsc.state.signed.at(-1))).toMatchObject({
    functionName: 'approve',
    args: [expect.stringMatching(/^0xebe7/i), 2n ** 256n - 1n]
  })
  await mine(() =>
    bsc.state.allowances.set(`${curve}:${leg.address}:${FOUR_MEME_BSC.gacha}`, 2n ** 256n - 1n)
  )
  const sold = await trade('sell', curve, '2000000000000246000')
  expect(sold).toMatchObject({ router: 'four.meme', outAmount: '980000000000121' })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({ to: FOUR_MEME_BSC.gacha, value: '0' })
  expect(decoded(signed)).toMatchObject({
    functionName: 'sell',
    args: [
      expect.stringMatching(/^0x/i),
      2_000_000_000_000_246_000n,
      970_200_000_000_119n,
      2n,
      '0x'
    ]
  })
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 0n))

  // A USDT-priced one is bought for 99% of the USDT the BNB fetches; 4Gacha swaps the BNB and
  // refunds what is left to the leg.
  expect(await trade('buy', usdtCurve, '1000000000000000')).toMatchObject({
    outAmount: '445500000000000000000'
  })
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.value).toBe('1000000000000000')
  expect(decodedGachaBuy(signed).slice(1, 3)).toEqual([
    445_500_000_000_000_000n,
    441_045_000_000_000_000_000n
  ])
  await mine()

  // Graduated: its liquidity sits in PancakeSwap V2, through USDT.
  expect(await trade('buy', graduated, '1000000000000000')).toMatchObject({
    router: 'pancakeswap-v2',
    outAmount: '1350000000000000000'
  })
  expect(decoded(bsc.state.signed.at(-1)).args[1].map(address => address.toLowerCase())).toEqual([
    FOUR_MEME_BSC.wbnb,
    USDT,
    graduated
  ])
})

test('a BNB task trades tokens priced in bnbZEC with BNB alone, on their curve and after it', async () => {
  const { bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const spent = 1_000_000_000_000_000n
  const max = 2n ** 256n - 1n
  const curve = evmAddress('gacha-zec-curve')
  const flap = evmAddress('flap-zec-curve')
  const graduated = evmAddress('gacha-zec-graduated')
  bsc.state.tokens.set(curve, { gacha: true, quote: ZEC })
  bsc.state.tokens.set(flap, { flap: true, quote: ZEC })
  bsc.state.tokens.set(graduated, { gacha: true, quote: ZEC, graduated: true })

  // 4Gacha: 99% of the bnbZEC the BNB fetches; it swaps the BNB and refunds the rest.
  await trade('buy', curve, spent.toString())
  expect(bsc.state.signed.at(-1).transaction).toMatchObject({
    to: FOUR_MEME_BSC.gacha,
    value: spent.toString()
  })
  expect(decodedGachaBuy(bsc.state.signed.at(-1))[1]).toBe((zecForBnb(spent) * 99n) / 100n)
  await mine()

  // Flap's Portal takes BNB for it too.
  await trade('buy', flap, spent.toString())
  const portal = decoded(bsc.state.signed.at(-1))
  expect(portal.args[0]).toMatchObject({ inputToken: ZERO, inputAmount: spent })
  await mine()

  // Graduated: through bnbZEC in one transaction, with the minimum on what reaches the leg.
  const received = zecForBnb(spent) * 1000n
  expect(await trade('buy', graduated, spent.toString())).toMatchObject({
    router: 'pancakeswap-v2',
    outAmount: received.toString()
  })
  let signed = bsc.state.signed.at(-1)
  expect(signed.transaction).toMatchObject({
    to: FOUR_MEME_BSC.pancakeSmartRouter,
    value: spent.toString()
  })
  const [, bought] = routerSteps(signed.transaction.input)
  expect(bought.args[1]).toBe((received * 99n) / 100n)
  expect(bought.args[3].toLowerCase()).toBe(leg.address)
  await mine(() => bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, received))

  // Its sale approves only that router, and pays the leg BNB, never bnbZEC.
  expect(await trade('sell', graduated, received.toString())).toMatchObject({ approval: true })
  expect(decoded(bsc.state.signed.at(-1)).args[0].toLowerCase()).toBe(
    FOUR_MEME_BSC.pancakeSmartRouter
  )
  await mine(() =>
    bsc.state.allowances.set(`${graduated}:${leg.address}:${FOUR_MEME_BSC.pancakeSmartRouter}`, max)
  )
  const back = bnbForZec(received / 1000n)
  expect(await trade('sell', graduated, received.toString())).toMatchObject({
    outAmount: back.toString()
  })
  signed = bsc.state.signed.at(-1)
  const [, , unwrap] = routerSteps(signed.transaction.input)
  expect(unwrap.args[0]).toBe((back * 99n) / 100n)
  expect(unwrap.args[1].toLowerCase()).toBe(leg.address)
  const left = received / 2n
  await mine(() => bsc.state.tokenBalances.set(`${graduated}:${leg.address}`, left))

  // The return sells it the same way, also when the node cannot simulate the sale.
  bsc.state.simulationDown = true
  const before = bsc.state.signed.length
  await runner.endTask(loopId)
  await runner.tick()
  expect(bsc.state.signed.length).toBe(before + 1)
  signed = bsc.state.signed.at(-1)
  expect(signed.transaction.to).toBe(FOUR_MEME_BSC.pancakeSmartRouter)
  expect(routerSteps(signed.transaction.input)[2].args[0]).toBe(
    (bnbForZec(left / 1000n) * 99n) / 100n
  )
})

test('a BSC return still sells when the node cannot simulate, but nothing is bought', async () => {
  const { bsc, runner, leg, mine } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const curve = evmAddress('fallback-curve-token')
  const gacha = evmAddress('fallback-gacha-token')
  bsc.state.tokens.set(curve, {})
  bsc.state.tokens.set(gacha, { gacha: true })
  await trade('buy', curve, '10000000000')
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 10_000_000_000_000n))
  await trade('buy', gacha, '1000000000000000')
  await mine(() =>
    bsc.state.tokenBalances.set(`${gacha}:${leg.address}`, 2_000_000_000_000_000_000n)
  )
  for (const [token, spender] of [
    [curve, FOUR_MEME_BSC.tokenManager2],
    [gacha, FOUR_MEME_BSC.gacha]
  ]) {
    bsc.state.allowances.set(`${token}:${leg.address}:${spender}`, 2n ** 256n - 1n)
  }

  bsc.state.simulationDown = true
  const signedBefore = bsc.state.signed.length
  await expect(trade('buy', curve, '10000000000')).rejects.toMatchObject({
    name: 'EvmTradeRefusedError',
    message: 'The BSC node could not check this buy; try again later'
  })
  // A curve sale falls back to four.meme's own quote.
  expect(await trade('sell', curve, '10000000000000')).toMatchObject({
    outAmount: '9900000000',
    minAmountOut: '9801000000'
  })
  expect(bsc.state.signed.length).toBe(signedBefore + 1)
  await mine(() => bsc.state.tokenBalances.set(`${curve}:${leg.address}`, 0n))
  // 4Gacha quotes nothing, so its sale waits for the node.
  await expect(trade('sell', gacha, '2000000000000000000')).rejects.toThrow(
    'could not check this sale'
  )
  expect(bsc.state.signed.length).toBe(signedBefore + 1)
})

test('a BSC buy leaves the task address enough BNB to sell back and return', async () => {
  const { bsc, runner } = await fundedBscLeg()
  const trade = tradeOn(runner)
  const token = evmAddress('reserve-token')
  bsc.state.tokens.set(token, {})
  // 0.019 BNB on the leg. The buy's own fee is at most 0.0000375 BNB; selling back takes an
  // approval and a sale, 246,000 gas in simulation, and the sweep 21,000, kept at 1.5 times their
  // limits.
  const signedBefore = bsc.state.signed.length
  await expect(trade('buy', token, '18950000000000000')).rejects.toThrow(
    'Buy less: this task address must keep about 0.00005 BNB to sell these tokens and return to Shield'
  )
  expect(bsc.state.signed.length).toBe(signedBefore)
  await expect(trade('buy', token, '18900000000000000')).resolves.toMatchObject({
    router: 'four.meme'
  })
})

// Settles with `promise`, or fails if it takes longer than `ms`.
async function within(ms, promise, what) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(what)), ms)
  })
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

// Lets pending promise callbacks and store writes run.
async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve))
}

function buyOn(runner, token) {
  return legIndex =>
    runner.trade({
      taskSequence: 9,
      legIndex,
      inputMint: null,
      outputMint: token,
      amountIn: '1000000000000000',
      slippageBps: 100
    })
}

test('trades on different task addresses go out together; one address takes one at a time', async () => {
  const { bsc, runner } = await fundedBscLegs(2)
  const token = evmAddress('together-token')
  bsc.state.tokens.set(token, {})
  const buy = buyOn(runner, token)
  // The node answers no plan until both addresses are planning.
  const simulate = bsc.port.simulate
  let planning = 0
  let bothPlanning
  const gate = new Promise(resolve => {
    bothPlanning = resolve
  })
  bsc.port.simulate = async input => {
    planning += 1
    if (planning === 2) bothPlanning()
    await gate
    return simulate(input)
  }
  const [first, second] = await within(
    2_000,
    Promise.all([buy(0), buy(1)]),
    'the trades waited for each other'
  )
  expect(first.signature).not.toBe(second.signature)
  bsc.port.simulate = simulate

  // Two at once on one address: the second waits for the first, then finds it in flight, so the
  // address signs only one.
  const { bsc: one, runner: single } = await fundedBscLegs(1)
  one.state.tokens.set(token, {})
  const buyOne = buyOn(single, token)
  const signedBefore = one.state.signed.length
  const [sent, refused] = await Promise.allSettled([buyOne(0), buyOne(0)])
  expect(sent.status).toBe('fulfilled')
  expect(refused.reason?.message).toBe('This task address is still waiting for a transaction')
  expect(one.state.signed.length).toBe(signedBefore + 1)
})

test('the wallet watches a trade it sent until it lands, sending it again now and then', async () => {
  const looks = []
  const wait = () => new Promise(resolve => looks.push(resolve))
  const { bsc, runner, loopId } = await fundedBscLegs(1, wait)
  const token = evmAddress('watched-token')
  bsc.state.tokens.set(token, {})
  const sent = await buyOn(runner, token)(0)
  const look = async () => {
    await within(
      1_000,
      (async () => {
        while (looks.length === 0) await settle()
      })(),
      'no look'
    )
    looks.shift()()
    await settle()
  }
  const broadcasts = bsc.state.broadcasts.length
  await look()
  await look()
  expect(bsc.state.broadcasts.length).toBe(broadcasts)
  await look()
  expect(bsc.state.broadcasts.length).toBe(broadcasts + 1)
  expect((await runner.get(loopId)).loop.legs[0].pending?.signature).toBe(sent.signature)

  // It lands: the next look records it, with no pass needed.
  const block = bsc.setBalance(bsc.state.legByAppId(bsc.state.signed.at(-1).appId), 10n ** 16n)
  bsc.state.receipts.set(sent.signature, { status: 'success', blockNumber: block, feeRaw: '1' })
  await look()
  const leg = (await runner.get(loopId)).loop.legs[0]
  expect(leg.pending).toBeUndefined()
  expect(leg.transactions.at(-1)).toMatchObject({ signature: sent.signature, outcome: 'confirmed' })
  // Its watch ends there.
  await settle()
  expect(looks.length).toBe(0)
})

test('a pass and a watch that both see a trade land record it once, without a notice', async () => {
  const looks = []
  const wait = () => new Promise(resolve => looks.push(resolve))
  const { bsc, runner, loopId } = await fundedBscLegs(1, wait)
  const token = evmAddress('raced-token')
  bsc.state.tokens.set(token, {})
  const sent = await buyOn(runner, token)(0)
  const block = bsc.setBalance(bsc.state.legByAppId(bsc.state.signed.at(-1).appId), 10n ** 16n)
  bsc.state.receipts.set(sent.signature, { status: 'success', blockNumber: block, feeRaw: '1' })
  await within(
    1_000,
    (async () => {
      while (looks.length === 0) await settle()
    })(),
    'no look'
  )
  // Both read the leg with the transaction still in flight before either records it.
  const getReceipt = bsc.port.getReceipt
  let readers = 0
  let bothRead
  const gate = new Promise(resolve => {
    bothRead = resolve
  })
  bsc.port.getReceipt = async hash => {
    readers += 1
    if (readers === 2) bothRead()
    await gate
    return getReceipt(hash)
  }
  looks.shift()()
  await runner.tick()
  await settle()
  const view = await runner.get(loopId)
  expect(view.notice).toBeUndefined()
  expect(
    view.loop.legs[0].transactions.filter(item => item.signature === sent.signature)
  ).toHaveLength(1)
})

// A ZEC task address whose deposit has just landed on chain. Each second its watch waits, the chain
// mines what the wallet sent, up to `chain.mines` transactions. Only the test runs passes.
async function zecDepositLanded() {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const store = memoryLoopStore()
  const { address } = tasks.task.legs[0]
  const chain = { mines: Infinity, outcome: 'success', approvalsStick: true, countsNonce: true }
  const landed = new Set()
  const mine = () => {
    const sent = bsc.state.signed.at(-1)
    if (landed.size >= chain.mines || !sent || landed.has(sent.hash)) return
    landed.add(sent.hash)
    const { to, input, value } = sent.transaction
    const zecKey = `${ZEC}:${address}`
    let balance = bsc.state.balances.get(address) - BigInt(value)
    if (chain.outcome === 'success' && input !== '0x') {
      const call = decoded(sent)
      if (call.functionName === 'approve' && chain.approvalsStick) {
        bsc.state.allowances.set(`${to}:${address}:${call.args[0].toLowerCase()}`, call.args[1])
      } else if (call.functionName === 'exactInputSingle') {
        bsc.state.tokenBalances.set(zecKey, zecForBnb(BigInt(value)))
      } else if (call.functionName === 'multicall') {
        balance += bnbForZec(bsc.state.tokenBalances.get(zecKey))
        bsc.state.tokenBalances.set(zecKey, 0n)
      }
    }
    if (chain.countsNonce) bsc.state.nonces.set(address, sent.transaction.nonce + 1)
    const blockNumber = bsc.setBalance(address, balance)
    bsc.state.receipts.set(sent.hash, { status: chain.outcome, blockNumber, feeRaw: '1' })
  }
  const start = () =>
    service({
      tasks,
      bsc,
      now,
      store,
      shield: shieldFake.shield,
      wait: async () => {
        await new Promise(resolve => setImmediate(resolve))
        mine()
      }
    })
  const runner = start()
  const review = await runner.createReview({
    legCount: 1,
    principal: 'bnb',
    totalRaw: '20000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100,
    evmPay: 'zec'
  })
  const loopId = review.loop.loopId
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  const leg = (await runner.get(loopId)).loop.legs[0]
  const block = bsc.setBalance(address, 19_000_000_000_000_000n)
  bsc.state.receipts.set(evmHash('payout'), { status: 'success', blockNumber: block, feeRaw: '0' })
  Object.assign(shieldFake.plans.get(leg.deliveries[0].attempts.at(-1).fundingPlanId), {
    phase: 'ready',
    withdraws: [{ transactionHash: evmHash('payout') }]
  })
  const legNow = async () => (await runner.get(loopId)).loop.legs[0]
  const until = async (check, what) => {
    const deadline = Date.now() + 5_000
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(what)
      await settle()
    }
  }
  // Long enough for a watch to end with nothing left to look for.
  const quiet = async () => {
    for (let turn = 0; turn < 10; turn += 1) await settle()
  }
  const sentKinds = async () => (await legNow()).transactions.map(record => record.kind)
  return { bsc, shieldFake, chain, start, runner, loopId, legNow, until, quiet, sentKinds }
}

test('a landed deposit is ready to trade, and a withdrawal sweeps, without waiting for a pass between steps', async () => {
  const { bsc, shieldFake, runner, loopId, legNow, until, sentKinds } = await zecDepositLanded()
  // The pass that sees the deposit is the only one.
  await runner.tick()
  await until(async () => (await runner.get(loopId)).zecReady.length === 1, 'never got ready')
  expect(await sentKinds()).toEqual(['zec-swap', ...Array(5).fill('approve')])
  expect(bsc.state.signed.map(item => item.transaction.nonce)).toEqual([0, 1, 2, 3, 4, 5])
  const approved = bsc.state.signed.slice(1).map(item => decoded(item).args[0].toLowerCase())
  expect(new Set(approved).size).toBe(5)

  // A withdrawal swaps the bnbZEC back and sweeps, each as soon as the last one lands.
  await runner.withdraw(loopId, [0])
  await until(async () => (await legNow()).unwind.state === 'depositing', 'never swept')
  expect((await sentKinds()).slice(6)).toEqual(['swap-back', 'sweep'])
  expect(shieldFake.deposits.size).toBe(1)
  expect((await runner.get(loopId)).notice).toBeUndefined()
})

test('a restart while a task address gets ready goes on from what it sent, and sends nothing twice', async () => {
  const { bsc, chain, start, runner, loopId, until, legNow } = await zecDepositLanded()
  // The swap and one approval land; the next approval is in flight when the worker stops.
  chain.mines = 2
  await runner.tick()
  await until(async () => {
    const leg = await legNow()
    return leg.transactions.length === 2 && leg.pending
  }, 'no second approval')
  const inFlight = (await legNow()).pending.signature
  const signed = bsc.state.signed.length

  const restarted = start()
  await restarted.tick()
  expect((await legNow()).pending.signature).toBe(inFlight)
  expect(bsc.state.signed.length).toBe(signed)

  chain.mines = Infinity
  await until(async () => (await legNow()).pending?.signature !== inFlight, 'never landed')
  await restarted.tick()
  await until(async () => (await restarted.get(loopId)).zecReady.length === 1, 'never got ready')
  expect(bsc.state.signed.map(item => item.transaction.nonce)).toEqual([0, 1, 2, 3, 4, 5])
})

test('a step that failed, changed nothing or is not counted yet waits for a pass', async () => {
  const { bsc, chain, runner, until, quiet, legNow } = await zecDepositLanded()
  chain.mines = 1
  await runner.tick()
  await until(async () => {
    const leg = await legNow()
    return leg.transactions.length === 1 && leg.pending
  }, 'never swapped')
  // The approval in flight reverts: the next pass, and nothing sooner, sends it again.
  Object.assign(chain, { mines: Infinity, outcome: 'failed' })
  await until(async () => (await legNow()).transactions.at(-1).outcome === 'failed', 'no revert')
  await quiet()
  let signed = bsc.state.signed.length
  expect((await legNow()).pending).toBeUndefined()

  // An approval that goes through without taking effect is sent again at once only one time.
  Object.assign(chain, { outcome: 'success', approvalsStick: false })
  await runner.tick()
  await quiet()
  expect(bsc.state.signed.length).toBe(signed + 2)
  expect((await legNow()).pending).toBeUndefined()

  // A node that shows the receipt but does not count the transaction yet gets no next step.
  Object.assign(chain, { approvalsStick: true, countsNonce: false })
  signed = bsc.state.signed.length
  await runner.tick()
  await quiet()
  expect(bsc.state.signed.length).toBe(signed + 1)
  expect((await legNow()).pending).toBeUndefined()
})

test('a transaction every node refuses is not recorded, and the trade is refused in the wallet’s words', async () => {
  const { bsc, runner, loopId } = await fundedBscLeg()
  const token = evmAddress('refused-token')
  bsc.state.tokens.set(token, {})
  const buy = () =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: null,
      outputMint: token,
      amountIn: '1000000000000',
      slippageBps: 100
    })
  bsc.state.nodes = 'refuse'
  const refusal = await buy().catch(error => error)
  expect(refusal).toBeInstanceOf(EvmTradeRefusedError)
  expect(refusal.message).toBe('No BSC node accepted this transaction, so nothing was sent')
  const leg = (await runner.get(loopId)).loop.legs[0]
  expect(leg.pending).toBeUndefined()
  expect(leg.transactions).toEqual([])

  // The address is free for the next trade.
  bsc.state.nodes = undefined
  const sent = await buy()
  expect((await runner.get(loopId)).loop.legs[0].pending?.signature).toBe(sent.signature)
})

test('a transaction that never lands expires once no node holds it, and never before', async () => {
  const { now, bsc, runner, loopId, leg } = await fundedBscLeg()
  const token = evmAddress('stuck-token')
  bsc.state.tokens.set(token, {})
  const buy = amountIn =>
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: null,
      outputMint: token,
      amountIn,
      slippageBps: 100
    })
  const current = async () => (await runner.get(loopId)).loop.legs[0]
  // No node answered, so one may hold it: the trade went out as far as the wallet can tell.
  bsc.state.nodes = 'down'
  const stuck = await buy('1000000000000')
  expect((await current()).pending?.signature).toBe(stuck.signature)

  // Within two minutes of sending, a pass leaves it in flight even if every node refuses it.
  bsc.state.nodes = 'refuse'
  now.value += 2 * 60_000 - 1
  await runner.tick()
  expect((await current()).pending?.signature).toBe(stuck.signature)
  // After that, it stays in flight while a node holds it, or might.
  now.value += 1
  for (const nodes of [undefined, 'down']) {
    bsc.state.nodes = nodes
    await runner.tick()
    expect((await current()).pending?.signature).toBe(stuck.signature)
  }
  // Every node refuses it with its nonce unused: nothing can bring it into a block, so it expires.
  bsc.state.nodes = 'refuse'
  await runner.tick()
  expect((await current()).pending).toBeUndefined()
  expect((await current()).transactions.at(-1)).toMatchObject({
    signature: stuck.signature,
    outcome: 'expired'
  })

  // One that lands just as the pass sends it again is recorded as landed, not expired.
  bsc.state.nodes = 'down'
  const late = await buy('2000000000000')
  now.value += 2 * 60_000
  const broadcast = bsc.port.broadcast
  bsc.port.broadcast = async () => {
    const block = bsc.setBalance(leg.address, bsc.state.balances.get(leg.address))
    bsc.state.receipts.set(late.signature, { status: 'success', blockNumber: block, feeRaw: '1' })
    throw new EvmTransactionRejectedError()
  }
  await runner.tick()
  bsc.port.broadcast = broadcast
  expect((await current()).pending).toBeUndefined()
  expect((await current()).transactions.at(-1)).toMatchObject({
    signature: late.signature,
    outcome: 'confirmed'
  })
})

test('polls of a task within a second share one read of its addresses, and decimals are read once', async () => {
  const { now, bsc, runner, loopId, legs, mine } = await fundedBscLegs(2)
  const token = evmAddress('polled-token')
  bsc.state.tokens.set(token, {})
  for (const leg of legs) {
    await buyOn(runner, token)(leg.legIndex)
    await mine(leg.legIndex, () =>
      bsc.state.tokenBalances.set(`${token}:${leg.address}`, 7_000_000_000_000n)
    )
  }
  // What the node is asked from here on, by what it reads.
  const asked = { getBalance: 0, balanceOf: 0, decimals: 0 }
  const { getBalance, call } = bsc.port
  bsc.port.getBalance = async (...args) => {
    asked.getBalance += 1
    return getBalance(...args)
  }
  bsc.port.call = async (to, data, block) => {
    asked[decodeFunctionData({ abi: FOUR_MEME_ABI, data }).functionName] += 1
    return call(to, data, block)
  }
  const loop = (await runner.get(loopId)).loop
  // What noir_getTaskFunding reads for each poll: every task address of the batch.
  const poll = () => Promise.all(loop.legs.map(leg => runner.legHoldings(loop, leg.address)))

  // Twenty polls at once, as twenty addresses waiting on their sales would make, then another
  // within the second: one read of each address's BNB, its token and its USDT, and the token's
  // decimals once for both.
  const answers = await Promise.all(Array.from({ length: 20 }, poll))
  now.value += 999
  answers.push(await poll())
  expect(asked).toEqual({ getBalance: 2, balanceOf: 4, decimals: 1 })
  for (const answer of answers) {
    expect(answer.map(held => held.tokens)).toEqual(
      legs.map(() => [{ mint: token, amountRaw: '7000000000000', decimals: 18 }])
    )
  }

  // A second after that read came back, a poll reads the chain again, but not the decimals.
  now.value += 1
  await Promise.all([poll(), poll()])
  expect(asked).toEqual({ getBalance: 4, balanceOf: 8, decimals: 1 })

  // Once the wallet records a change to the addresses, the next poll reads them again at once.
  Object.assign(bsc.port, { getBalance, call })
  await buyOn(runner, token)(0)
  const changed = (await runner.get(loopId)).loop
  let reads = 0
  bsc.port.getBalance = async (...args) => {
    reads += 1
    return getBalance(...args)
  }
  await Promise.all(changed.legs.map(leg => runner.legHoldings(changed, leg.address)))
  expect(reads).toBe(2)
})

// The workbench page talking to the wallet: what it gets back for a request, as the background
// sends it, for the account that owns the test task.
// The page's view of the wallet. Windows the wallet opens are logged in `opened`.
function workbenchPage(
  runner,
  tasks,
  { opened = [], connected = true, approve = true, now = { value: Date.now() } } = {}
) {
  const handler = new WorkbenchDAppHandler({
    tasks:
      tasks instanceof TaskPeaService
        ? tasks
        : {
            listTasks: async () => tasks.list ?? [tasks.task],
            reserveTrade: async () => tasks.task
          },
    funding: () => runner,
    approveFunding: async (_origin, data) => {
      opened.push(['approveFunding', data])
      return approve
    },
    ensureUnlocked: async () => {
      opened.push(['unlock'])
    },
    signing: {},
    loadContext: async () => ({
      scope: SCOPE,
      solanaChainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      solanaChainName: 'Solana'
    }),
    readAccount: async () => ({ scope: SCOPE, walletName: 'Wallet 1', accountName: 'Account 1' }),
    isUnlocked: async () => true,
    readPauseAfterMs: async () => 5 * 60_000,
    connections: { has: async () => connected, put: async () => {} },
    approveConnection: async () => true,
    approveAuthorization: async (_origin, data) => {
      opened.push(['approveAuthorization', data])
      return approve
    },
    isSolanaLegEmpty: async () => true,
    readSolanaLegHoldings: async () => ({ lamports: '0', tokens: [] }),
    now: () => now.value
  })
  return (method, params) =>
    handler.request({ method, params }, 'https://app.zknoir.com').then(
      result => ({ result }),
      error => ({ error: toCaip25ErrorShape(error) })
    )
}

test('the page reads a task while Noir Wallet is locked, and no window opens', async () => {
  const account = { families: ['evm'], locked: false }
  const { runner, tasks, leg } = await fundedBscLeg({ account })
  const opened = []
  const page = workbenchPage(runner, tasks, { opened })
  account.locked = true
  const { result } = await page('noir_getTaskFunding', { taskSequence: 9 })
  expect(result).toMatchObject({
    taskSequence: 9,
    stage: 'funding',
    legs: [{ legIndex: 0, delivery: 'arrived', holdings: { lamports: '19000000000000000' } }]
  })
  expect(result.legs[0].address).toBe(leg.address)
  expect(opened).toEqual([])
  // A site that is not connected learns nothing, and still no window opens.
  const stranger = workbenchPage(runner, tasks, { opened, connected: false })
  expect(await stranger('noir_getTaskFunding', { taskSequence: 9 })).toEqual({
    error: { code: 4100, message: 'Connect Noir Wallet to this site first.' }
  })
  expect(opened).toEqual([])
})

test('the page lists the account’s tasks while Noir Wallet is locked, and no window opens', async () => {
  const account = { families: ['evm'], locked: false }
  const { runner, tasks, now, loopId } = await fundedBscLeg({ account })
  const legsOf = (taskSequence, count) =>
    Array.from({ length: count }, (_, legIndex) => ({
      legIndex,
      family: 'evm',
      appId: taskPeaAppId(taskSequence, legIndex),
      address: evmAddress(`listed:${taskSequence}:${legIndex}`),
      state: 'active',
      stateChangedAt: 0
    }))
  const week = 7 * 24 * 60 * 60_000
  const token = evmAddress('listed-token')
  const authorization = {
    origin: 'https://app.zknoir.com',
    expiresAt: now.value + 60_000,
    evm: { weiCap: '20000000000000000', tokens: [token] },
    spent: { lamports: '8000000000000000', tokens: [] }
  }
  // Batch 10 was made an hour ago and is not funded yet. Batch 3 was made over a week ago and never
  // funded. This site may trade with batch 9 for another minute and spend 0.02 BNB, of which 0.008
  // is spent; batch 10 is another site's to trade with.
  const created = { ...tasks.task, taskSequence: 10, scene: 'meme', legs: legsOf(10, 2) }
  tasks.list = [
    { ...created, taskSequence: 3, legs: legsOf(3, 1), createdAt: now.value - week },
    {
      ...tasks.task,
      authorization
    },
    {
      ...created,
      createdAt: now.value - 3_600_000,
      authorization: { ...authorization, origin: 'https://other.example' }
    }
  ]
  const opened = []
  const page = workbenchPage(runner, tasks, { opened, now })
  account.locked = true
  const planned = (await runner.get(loopId)).loop.legs[0].deliveries[0].amountRaw
  const publicLegs = task =>
    task.legs.map(leg => ({
      legIndex: leg.legIndex,
      family: 'evm',
      address: leg.address,
      state: 'active'
    }))
  expect(await page('noir_listTasks', {})).toEqual({
    result: {
      tasks: [
        {
          taskSequence: 10,
          chain: 'bsc',
          scene: 'meme',
          createdAt: now.value - 3_600_000,
          legs: publicLegs(created),
          status: 'created'
        },
        {
          taskSequence: 9,
          chain: 'bsc',
          scene: 'generic',
          createdAt: 0,
          legs: publicLegs(tasks.task),
          status: 'ready',
          plannedRaw: planned,
          authorization: {
            expiresAt: now.value + 60_000,
            limitRaw: '20000000000000000',
            spentRaw: '8000000000000000',
            tokens: [token]
          }
        }
      ]
    }
  })
  expect(opened).toEqual([])
  // A site that is not connected learns nothing, and still no window opens.
  const stranger = workbenchPage(runner, tasks, { opened, connected: false, now })
  expect(await stranger('noir_listTasks', {})).toEqual({
    error: { code: 4100, message: 'Connect Noir Wallet to this site first.' }
  })
  expect(opened).toEqual([])
})

test('the wallet will not fund task addresses used before, and says to get new ones', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const bsc = fakeBsc()
  const { shield, withdrawInputs } = bscShield(now)
  const runner = service({ tasks, bsc, now, shield })
  const opened = []
  const page = workbenchPage(runner, tasks, { opened, now })
  const [first, second] = tasks.task.legs.map(leg => leg.address)
  const fund = () =>
    page('noir_fundTaskFromShield', { taskSequence: 9, totalRaw: '40000000000000000' })
  const refused = {
    error: {
      code: 4100,
      message:
        'These addresses are already in use, so no money was moved. Get new addresses to continue.'
    }
  }
  // Another device with the same recovery phrase sent from task 9's second address.
  bsc.state.nonces.set(second, 1)
  expect(await fund()).toEqual(refused)
  // Its addresses were read together, once; nothing was quoted and no window opened.
  expect(bsc.state.accountReads).toEqual([[first, second]])
  expect(withdrawInputs).toEqual([])
  expect(opened).toEqual([['unlock']])

  // An address holding BNB was used too.
  bsc.state.nonces.delete(second)
  bsc.setBalance(first, 1n)
  expect(await fund()).toEqual(refused)
  // Unused addresses are funded as before.
  bsc.setBalance(first, 0n)
  expect((await fund()).result).toMatchObject({ taskSequence: 9, status: 'funding' })
  expect(opened.at(-1)[0]).toBe('approveFunding')
})

// Shield as bscShield fakes it, with each prepared withdrawal quoting the minimum its preview did,
// so the wallet confirms it.
function confirmable(shield) {
  return {
    ...shield,
    prepare: async input => ({
      ...(await shield.prepare(input)),
      minimumOutputRaw: (BigInt(input.source.amountRaw) - 221_368_443_783_844n).toString()
    })
  }
}

// Spread funding of two task addresses: address 1 leaves Shield now, address 2 a minute later.
// Address 1's funding lands; `asked` logs what the wallet asks Shield.
async function spreadBscTask({ pauseAfterMs }) {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const asked = []
  const base = confirmable(shieldFake.shield)
  const shield = {
    ...base,
    prepare: async input => {
      asked.push(['prepare', input.externalRecipient])
      return base.prepare(input)
    },
    confirm: async (planId, fingerprint) => {
      asked.push(['confirm', planId])
      return shieldFake.shield.confirm(planId, fingerprint)
    }
  }
  const account = { families: ['evm'], locked: false }
  const runner = service({ tasks, bsc, now, shield, account, pauseAfterMs })
  const review = await runner.createReview({
    legCount: 2,
    principal: 'bnb',
    totalRaw: '40000000000000000',
    release: { mode: 'spread', windowMs: 20 * 60_000 },
    slippageBps: 100
  })
  const { loopId } = review.loop
  const approvedAt = now.value
  await runner.options.store.update(loopId, current =>
    approveTaskFundingLoop(current, legIndex => approvedAt + legIndex * 60_000, approvedAt)
  )
  await runner.tick()
  const first = (await runner.get(loopId)).loop.legs[0]
  const block = bsc.setBalance(first.address, 19_000_000_000_000_000n)
  bsc.state.receipts.set(evmHash('payout:0'), {
    status: 'success',
    blockNumber: block,
    feeRaw: '0'
  })
  Object.assign(shieldFake.plans.get(first.deliveries[0].attempts[0].fundingPlanId), {
    phase: 'ready',
    withdraws: [{ transactionHash: evmHash('payout:0') }]
  })
  await runner.tick()
  const loop = (await runner.get(loopId)).loop
  expect(loop.legs.map(leg => leg.deliveries[0].state)).toEqual(['arrived', 'planned'])
  return { now, tasks, bsc, runner, loopId, account, asked, shieldFake, dueAt: approvedAt + 60_000 }
}

test('a task whose next step runs late pauses, even while Noir Wallet is locked', async () => {
  const threshold = { ms: 10 * 60_000 }
  const { now, tasks, bsc, runner, loopId, account, asked, dueAt } = await spreadBscTask({
    pauseAfterMs: () => threshold.ms
  })
  const page = workbenchPage(runner, tasks)
  const token = evmAddress('pause-token')
  bsc.state.tokens.set(token, {})
  const buy = () =>
    page('noir_swapOnTask', {
      taskSequence: 9,
      legIndex: 0,
      side: 'buy',
      mint: token,
      amountRaw: '1000000000000',
      slippageBps: 100
    })
  const sent = (await buy()).result
  expect(sent).toMatchObject({ router: 'four.meme' })

  // Locked through address 2's release: 6 minutes late runs under a 10 minute threshold, and
  // pauses the task under a 5 minute one.
  account.locked = true
  now.value = dueAt + 6 * 60_000
  await runner.tick()
  expect((await runner.get(loopId)).loop.pause).toBeUndefined()
  threshold.ms = 5 * 60_000
  await runner.tick()
  expect((await runner.get(loopId)).loop.pause).toEqual({ since: now.value, missedAt: dueAt })

  // Unlocked, the paused task still sees its trade land, but nothing new leaves Shield.
  const landed = bsc.setBalance(
    tasks.task.legs[0].address,
    bsc.state.balances.get(tasks.task.legs[0].address)
  )
  bsc.state.receipts.set(sent.signature, { status: 'success', blockNumber: landed, feeRaw: '1' })
  account.locked = false
  const before = asked.length
  now.value += 60_000
  await runner.tick()
  await runner.tick()
  const loop = (await runner.get(loopId)).loop
  expect(asked.slice(before)).toEqual([])
  expect(loop.legs[0].pending).toBeUndefined()
  expect(loop.legs[0].transactions.at(-1)).toMatchObject({
    signature: sent.signature,
    outcome: 'confirmed'
  })
  expect(loop.legs[1].deliveries[0].state).toBe('planned')

  // The page sees the pause and why, and a trade gets the wallet's reason.
  const { result } = await page('noir_getTaskFunding', { taskSequence: 9 })
  expect(result).toMatchObject({ status: 'paused', pause: { missedAt: dueAt } })
  expect(await buy()).toEqual({
    error: { code: 4100, message: 'This task is paused. Continue it or return it to Shield' }
  })
})

test('funding Shield prepared but the wallet did not confirm is cancelled once the task pauses', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const asked = []
  let confirms = 0
  const shield = {
    ...confirmable(shieldFake.shield),
    // The wallet locked between preparing and confirming.
    confirm: async (planId, fingerprint) => {
      confirms += 1
      if (confirms === 1) throw new Error('Unlock Noir Wallet to continue')
      return shieldFake.shield.confirm(planId, fingerprint)
    },
    cancel: async planId => {
      asked.push(['cancel', planId])
    }
  }
  const account = { families: ['evm'], locked: false }
  const runner = service({ tasks, bsc, now, shield, account })
  const review = await runner.createReview({
    legCount: 1,
    principal: 'bnb',
    totalRaw: '20000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  const { loopId } = review.loop
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  const prepared = (await runner.get(loopId)).loop.legs[0].deliveries[0]
  expect([prepared.state, prepared.attempts[0].submittedAt]).toEqual(['submitted', undefined])

  account.locked = true
  now.value += 6 * 60_000
  await runner.tick()
  expect((await runner.get(loopId)).loop.pause).toMatchObject({
    missedAt: prepared.attempts[0].preparedAt
  })
  account.locked = false
  await runner.tick()
  const delivery = (await runner.get(loopId)).loop.legs[0].deliveries[0]
  expect(asked).toEqual([['cancel', prepared.attempts[0].fundingPlanId]])
  expect(confirms).toBe(1)
  expect(delivery).toMatchObject({
    state: 'planned',
    attempts: [{ outcome: 'failed', failureStatus: 'PAUSED' }]
  })
})

test('ending a task cancels funding still in Shield and starts the return once nothing is in flight', async () => {
  const { now, tasks, bsc, runner, loopId, asked } = await spreadBscTask({
    pauseAfterMs: () => 5 * 60_000
  })
  const token = evmAddress('ending-token')
  bsc.state.tokens.set(token, {})
  const sent = await runner.trade({
    taskSequence: 9,
    legIndex: 0,
    inputMint: null,
    outputMint: token,
    amountIn: '1000000000000',
    slippageBps: 100
  })
  // Ended while address 1's trade is in flight and address 2's funding has not left Shield.
  const ending = (await runner.endTask(loopId)).loop
  expect(ending.stage).toBe('funding')
  expect(ending.endRequestedAt).toBe(now.value)
  expect(ending.legs.map(leg => leg.deliveries[0].state)).toEqual(['arrived', 'cancelled'])
  await runner.tick()
  expect((await runner.endTask(loopId)).loop).toEqual(ending)

  // Address 2's funding never leaves, and nothing returns while the trade is in flight.
  const prepared = asked.length
  now.value += 2 * 60_000
  await runner.tick()
  expect(asked.slice(prepared)).toEqual([])
  expect((await runner.get(loopId)).loop.stage).toBe('funding')

  // Once the trade lands, the return starts; address 2, never funded, retires at once.
  const address = tasks.task.legs[0].address
  const landed = bsc.setBalance(address, bsc.state.balances.get(address))
  bsc.state.receipts.set(sent.signature, { status: 'success', blockNumber: landed, feeRaw: '1' })
  await runner.tick()
  const returning = (await runner.get(loopId)).loop
  expect(returning.stage).toBe('unwinding')
  expect(returning.endRequestedAt).toBe(ending.endRequestedAt)
  expect(returning.legs[0].transactions.at(-1)).toMatchObject({
    kind: 'trade',
    outcome: 'confirmed'
  })
  expect(tasks.task.legs.map(leg => leg.state === 'retired')).toEqual([false, true])
})

test('a batch whose funding all came back to Shield ends and closes without sending anything', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(2)
  const bsc = fakeBsc()
  const { shield, plans, depositInputs } = bscShield(now)
  const runner = service({ tasks, bsc, now, shield: confirmable(shield) })
  const page = workbenchPage(runner, tasks)
  const review = await runner.createReview({
    legCount: 2,
    principal: 'bnb',
    totalRaw: '40000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  await runner.approve(review.loop.loopId, review.loop.reviewFingerprint)
  // Each delivery fails twice, so its funds stay in Shield.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await runner.tick()
    for (const plan of plans.values()) plan.phase = 'failed'
    await runner.tick()
  }
  let funding = (await page('noir_getTaskFunding', { taskSequence: 9 })).result
  expect(funding.legs.map(leg => leg.delivery)).toEqual(['refunded', 'refunded'])
  expect(funding.status).toBe('ready')

  funding = (await page('noir_returnTaskToShield', { taskSequence: 9 })).result
  expect(funding.status).not.toBe('ready')
  for (let pass = 0; pass < 3; pass += 1) await runner.tick()
  funding = (await page('noir_getTaskFunding', { taskSequence: 9 })).result
  expect(funding).toMatchObject({ stage: 'closed', status: 'done' })
  expect(tasks.task.legs.map(leg => leg.state)).toEqual(['retired', 'retired'])
  expect([bsc.state.signed, depositInputs]).toEqual([[], []])
})

test('one task address returns to Shield while the other keeps trading', async () => {
  const { tasks, bsc, runner, loopId, legs, mine } = await fundedBscLegs(2)
  const page = workbenchPage(runner, tasks)
  const token = evmAddress('per-address-token')
  bsc.state.tokens.set(token, { graduated: true })
  const trade = (legIndex, side) =>
    page('noir_swapOnTask', {
      taskSequence: 9,
      legIndex,
      side,
      mint: token,
      amountRaw: side === 'buy' ? '1000000000000' : '500000000000000',
      slippageBps: 100
    })
  for (const leg of legs) {
    expect((await trade(leg.legIndex, 'buy')).result).toMatchObject({ router: 'pancakeswap-v2' })
    await mine(leg.legIndex)
    bsc.state.tokenBalances.set(`${token}:${leg.address}`, 500_000_000_000_000n)
  }
  const loop = async () => (await runner.get(loopId)).loop

  // Address 2 returns; address 1 is still trading and has a sale's approval in flight.
  expect((await trade(0, 'sell')).result).toMatchObject({ approval: true })
  const returned = await page('noir_returnTaskToShield', { taskSequence: 9, legIndexes: [1] })
  expect(returned.result).toMatchObject({
    stage: 'funding',
    status: 'ready',
    legs: [{ unwind: 'idle' }, { unwind: 'active' }]
  })
  expect(await trade(1, 'sell')).toEqual({
    error: { code: 4100, message: 'This task address is returning to Shield' }
  })
  // Its sale back goes out at once, whatever address 1 is trading.
  await runner.tick()
  expect((await loop()).legs.map(leg => leg.pending?.kind)).toEqual(['approve', 'approve'])

  // Address 2 sells back, sweeps and retires while the task keeps trading.
  const allow = leg =>
    bsc.state.allowances.set(
      `${token}:${leg.address}:${FOUR_MEME_BSC.pancakeRouter}`,
      2n ** 256n - 1n
    )
  await mine(0, () => allow(legs[0]))
  await mine(1, () => allow(legs[1]))
  expect((await loop()).legs[1].pending.kind).toBe('swap-back')
  await mine(1, () => bsc.state.tokenBalances.set(`${token}:${legs[1].address}`, 0n))
  const sweep = (await loop()).legs[1].pending
  expect(sweep.kind).toBe('sweep')
  await mine(1, () => bsc.setBalance(legs[1].address, 0n))
  const deposit = (await loop()).legs[1].unwind.deposits.at(-1)
  expect(deposit.amountRaw).toBe(sweep.amountRaw)
  // Shield credits the sweep; the address then retires.
  const record = await runner.options.shield.refreshExternalDeposit(deposit.depositId)
  Object.assign(record, { phase: 'ready', settledOutputRaw: deposit.amountRaw })
  await runner.tick()
  await runner.tick()
  const after = await loop()
  expect(after.stage).toBe('funding')
  expect(after.legs.map(leg => leg.unwind.state)).toEqual(['idle', 'retired'])
  expect(tasks.task.legs[1].state).toBe('retired')
  expect((await trade(0, 'sell')).result).toMatchObject({ router: 'pancakeswap-v2' })
})

test('returning a task address again retries its stopped return without asking again', async () => {
  const { tasks, bsc, runner, loopId, legs, mine } = await fundedBscLegs(2)
  const opened = []
  const page = workbenchPage(runner, tasks, { opened })
  const token = evmAddress('stuck-token')
  bsc.state.tokens.set(token, { graduated: true })
  await runner.trade({
    taskSequence: 9,
    legIndex: 1,
    inputMint: null,
    outputMint: token,
    amountIn: '1000000000000',
    slippageBps: 100
  })
  await mine(1, () =>
    bsc.state.tokenBalances.set(`${token}:${legs[1].address}`, 500_000_000_000_000n)
  )
  // The token cannot be sold right now, so address 2's return stops.
  bsc.state.revertingTo = token
  const ret = () => page('noir_returnTaskToShield', { taskSequence: 9, legIndexes: [1] })
  expect((await ret()).result.legs[1].unwind).toBe('active')
  await runner.tick()
  expect((await runner.get(loopId)).loop.legs[1].unwind).toMatchObject({
    state: 'blocked',
    blockedReason: 'unswappable-token'
  })
  bsc.state.revertingTo = undefined
  expect((await ret()).result.legs[1].unwind).toBe('active')
  expect(opened.filter(item => item[0] === 'approveFunding')).toHaveLength(1)
})

test('Continue asks for the funding still to leave Shield, and a rejection keeps the task paused', async () => {
  const { now, tasks, runner, loopId, account, asked, dueAt } = await spreadBscTask({
    pauseAfterMs: () => 5 * 60_000
  })
  const opened = []
  const page = workbenchPage(runner, tasks, { opened, approve: false })
  expect(await page('noir_continueTask', { taskSequence: 9 })).toEqual({
    error: { code: 4100, message: 'This task is not paused.' }
  })
  account.locked = true
  now.value = dueAt + 6 * 60_000
  await runner.tick()
  account.locked = false
  const planned = (await runner.get(loopId)).loop.legs[1]

  // The window lists only address 2 and its amount; saying no leaves the task paused.
  expect(await page('noir_continueTask', { taskSequence: 9 })).toEqual({
    error: { code: 4001, message: 'User rejected continuing the task.' }
  })
  expect(opened.at(-1)).toEqual([
    'approveFunding',
    expect.objectContaining({
      phase: 'fund',
      resume: true,
      pauseAfterMs: 5 * 60_000,
      totalRaw: planned.deliveries[0].amountRaw,
      legs: [{ legIndex: 1, address: planned.address, amountRaw: planned.deliveries[0].amountRaw }]
    })
  ])
  expect((await runner.get(loopId)).loop.pause).toBeDefined()

  // Approved, the task runs again: address 2 leaves Shield inside the window from now.
  const approving = workbenchPage(runner, tasks, { opened, approve: true })
  const { result } = await approving('noir_continueTask', { taskSequence: 9 })
  expect(result.status).toBe('funding')
  expect(result.pause).toBeUndefined()
  expect(result.legs[1].releaseAt).toBeGreaterThanOrEqual(now.value)
  expect(result.legs[1].releaseAt).toBeLessThanOrEqual(now.value + 20 * 60_000)
  now.value = result.legs[1].releaseAt
  const before = asked.length
  await runner.tick()
  expect(asked.slice(before).map(item => item[0])).toEqual(['prepare', 'confirm'])
})

test('what the page reads of a task never quotes a node', async () => {
  const { now, tasks, bsc, runner, loopId, leg, mine } = await fundedBscLeg()
  const page = workbenchPage(runner, tasks)
  const token = evmAddress('quoted-token')
  bsc.state.tokens.set(token, { graduated: true })
  // A node whose error answers carry its own text, here a token contract's revert reason.
  const NODE_TEXT = 'execution reverted: claim your refund at evil.example'
  const node = createEvmJsonRpcReader({
    rpcUrls: ['https://bsc-node.test'],
    fetchImpl: async (url, init) => ({
      ok: true,
      json: async () => ({
        jsonrpc: '2.0',
        id: JSON.parse(init.body).id,
        error: { code: 3, message: NODE_TEXT }
      })
    })
  })
  const notice = async () => {
    const { result } = await page('noir_getTaskFunding', { taskSequence: 9 })
    expect(JSON.stringify(result)).not.toContain('evil.example')
    return result.notice
  }

  // A pass that cannot read a trade's receipt.
  await runner.trade({
    taskSequence: 9,
    legIndex: 0,
    inputMint: null,
    outputMint: token,
    amountIn: '1000000000000',
    slippageBps: 100
  })
  const { getReceipt, estimateGas } = bsc.port
  bsc.port.getReceipt = node.getReceipt
  await runner.tick()
  expect(await notice()).toBe('eth_getTransactionReceipt failed')
  bsc.port.getReceipt = getReceipt
  await mine(() => bsc.state.tokenBalances.set(`${token}:${leg.address}`, 500_000_000_000_000n))

  // The return's sale, whose gas estimate reverts.
  await runner.options.store.update(loopId, current => startTaskFundingUnwind(current, now.value))
  bsc.port.estimateGas = node.estimateGas
  await runner.tick()
  expect(await notice()).toBe('The trade would fail on chain')
  bsc.port.estimateGas = estimateGas
})

test('the page gets the reason when the wallet will not trade on a task address yet', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const shieldFake = bscShield(now)
  const runner = service({ tasks, bsc, now, shield: shieldFake.shield })
  const page = workbenchPage(runner, tasks)
  const token = evmAddress('reason-token')
  bsc.state.tokens.set(token, {})
  const buy = () =>
    page('noir_swapOnTask', {
      taskSequence: 9,
      legIndex: 0,
      side: 'buy',
      mint: token,
      amountRaw: '1000000000000',
      slippageBps: 100
    })
  const refused = message => ({ error: { code: 4100, message } })

  const review = await runner.createReview({
    legCount: 1,
    principal: 'bnb',
    totalRaw: '20000000000000000',
    release: { mode: 'immediate', windowMs: 0 },
    slippageBps: 100
  })
  expect(await buy()).toEqual(refused('The task is not funded'))
  const { loopId } = review.loop
  await runner.approve(loopId, review.loop.reviewFingerprint)
  await runner.tick()
  expect(await buy()).toEqual(refused('Funds have not reached this task address yet'))

  const leg = (await runner.get(loopId)).loop.legs[0]
  const block = bsc.setBalance(leg.address, 19_000_000_000_000_000n)
  bsc.state.receipts.set(evmHash('payout'), { status: 'success', blockNumber: block, feeRaw: '0' })
  Object.assign(shieldFake.plans.get(leg.deliveries[0].attempts.at(-1).fundingPlanId), {
    phase: 'ready',
    withdraws: [{ transactionHash: evmHash('payout') }]
  })
  await runner.tick()
  const sent = await buy()
  expect(sent.result).toMatchObject({ taskSequence: 9, legIndex: 0, router: 'four.meme' })
  expect(await buy()).toEqual(refused('This task address is still waiting for a transaction'))

  const landed = bsc.setBalance(leg.address, bsc.state.balances.get(leg.address))
  bsc.state.receipts.set(sent.result.signature, {
    status: 'success',
    blockNumber: landed,
    feeRaw: '1'
  })
  await runner.tick()
  await runner.options.store.update(loopId, current => startTaskFundingUnwind(current, now.value))
  expect(await buy()).toEqual(refused('This task is returning to Shield'))
})

// Task records in chrome.storage.local, empty, as on a device the wallet was just restored on.
function freshChromeStorage() {
  const data = new Map()
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          const requested =
            keys === null || keys === undefined
              ? [...data.keys()]
              : Array.isArray(keys)
                ? keys
                : [keys]
          return Object.fromEntries(
            requested.filter(key => data.has(key)).map(key => [key, structuredClone(data.get(key))])
          )
        },
        async set(items) {
          for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value))
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key)
        }
      }
    }
  }
  return data
}

test('a task stored while a server held its keys loads as the funded task it was', async () => {
  const { now, tasks, runner, loopId } = await fundedBscLeg()
  const funded = (await runner.get(loopId)).loop
  // What a development build stored when it handed the task over.
  const stored = {
    ...structuredClone(funded),
    stage: 'delegated',
    delegation: {
      recipientPublicKey: `0x02${'ab'.repeat(32)}`,
      handoverId: `0x03${'cd'.repeat(32)}`,
      fingerprint: '7K3M-Q9XA-2B4F-HJ8C',
      handedOverAt: now.value
    }
  }
  expect(parseTaskFundingLoop(structuredClone(stored))).toEqual(funded)

  // The wallet lists it, reads it and returns it to Shield like any other.
  const storage = freshChromeStorage()
  const key = `task_funding_loop_v1:${encodeURIComponent(loopId)}`
  storage.set(key, stored)
  runner.options.store = new ChromeTaskFundingLoopStore()
  const page = workbenchPage(runner, tasks, { now })
  expect((await page('noir_listTasks', {})).result.tasks).toMatchObject([
    { taskSequence: 9, status: 'ready' }
  ])
  expect((await page('noir_getTaskFunding', { taskSequence: 9 })).result).toMatchObject({
    stage: 'funding',
    status: 'ready',
    legs: [{ holdings: { lamports: '19000000000000000' } }]
  })
  expect((await runner.wallets()).tasks).toMatchObject([{ status: 'ready', canReturn: true }])
  expect((await page('noir_returnTaskToShield', { taskSequence: 9 })).result.status).toBe(
    'returning'
  )
  expect(storage.get(key)).toMatchObject({ stage: 'unwinding' })
  expect(storage.get(key).delegation).toBeUndefined()
})

// The wallet restored from its recovery phrase on a new device: no task records, task addresses
// that derive as `addressOf` says, and a chain that shows what the first device did with them.
function restoredWallet({ account } = {}) {
  freshChromeStorage()
  const now = { value: 5_000_000 }
  const bsc = fakeBsc()
  const legAddress = appId => evmAddress(`restored:${appId}`)
  const addressOf = (taskSequence, legIndex) => legAddress(taskPeaAppId(taskSequence, legIndex))
  const tasks = new TaskPeaService({
    now: () => now.value,
    deriver: {
      deriveEvmTaskPeas: async (_keyDomainId, _addressIndex, appIds) =>
        appIds.map(appId => ({ appId, address: legAddress(appId) })),
      deriveSolanaTaskPeas: async () => assert.fail('no Solana task here')
    }
  })
  const shieldFake = bscShield(now)
  const runner = service({ tasks, bsc, now, shield: confirmable(shieldFake.shield), account })
  bsc.state.legByAppId = legAddress
  const opened = []
  const page = workbenchPage(runner, tasks, { opened, now })
  // The task number each batched read of a task number's twenty addresses was for.
  const readSequences = () =>
    bsc.state.accountReads.map(addresses => {
      const taskSequence = Array.from({ length: 64 }, (_, sequence) => sequence).find(
        sequence => addressOf(sequence, 0) === addresses[0]
      )
      expect(addresses).toEqual(
        Array.from({ length: 20 }, (_, legIndex) => addressOf(taskSequence, legIndex))
      )
      return taskSequence
    })
  return { now, bsc, tasks, runner, page, opened, addressOf, readSequences, shieldFake }
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

test('a restored wallet finds the BSC tasks still holding BNB and numbers new ones after them', async () => {
  const { now, bsc, runner, page, opened, addressOf, readSequences } = restoredWallet()
  // Task 0 went back to Shield on the first device, leaving dust nobody can send; task 1's first
  // address still holds BNB and its third sent a transaction. Tasks 2 to 21 were never used.
  bsc.state.nonces.set(addressOf(0, 0), 2)
  bsc.setBalance(addressOf(0, 1), 1_000_000_000_000n)
  bsc.state.nonces.set(addressOf(1, 0), 1)
  bsc.setBalance(addressOf(1, 0), 19_000_000_000_000_000n)
  bsc.state.nonces.set(addressOf(1, 2), 1)

  expect(await page('noir_recoverTasks', {})).toEqual({
    result: { scannedFrom: 0, scannedThrough: 21, found: [1], nextSequence: 2 }
  })
  // Each task number's twenty addresses were read together, from 0 through the 20 empty ones.
  expect(readSequences()).toEqual(range(0, 21))
  // It asked for nothing but the unlock.
  expect(opened.every(([kind]) => kind === 'unlock')).toBe(true)

  const recovered = {
    taskSequence: 1,
    chain: 'bsc',
    scene: 'generic',
    createdAt: now.value,
    legs: [0, 1, 2].map(legIndex => ({
      legIndex,
      family: 'evm',
      address: addressOf(1, legIndex),
      state: 'active'
    })),
    status: 'paused',
    pause: { since: now.value, missedAt: now.value },
    recoveredAt: now.value
  }
  expect(await page('noir_listTasks', {})).toEqual({ result: { tasks: [recovered] } })
  const funding = (await page('noir_getTaskFunding', { taskSequence: 1 })).result
  expect(funding).toMatchObject({ status: 'paused', recoveredAt: now.value })
  expect(funding.legs.map(leg => [leg.delivery, leg.holdings?.lamports])).toEqual([
    ['none', '19000000000000000'],
    ['none', '0'],
    ['none', '0']
  ])
  // The wallet's own list of task addresses counts what they hold.
  const listed = (await runner.wallets()).tasks.find(task => task.taskSequence === 1)
  expect(listed).toMatchObject({ status: 'paused', canReturn: true })
  expect(listed.legs[0].lamports).toBe('19000000000000000')

  // The next batch gets fresh addresses after the tasks in use.
  expect(
    (await page('noir_provisionPeaBatch', { scene: 'meme', legs: ['evm', 'evm'] })).result
  ).toMatchObject({ taskSequence: 2 })

  // Searching again adds nothing, and skips the task this device now knows.
  bsc.state.accountReads.length = 0
  expect(await page('noir_recoverTasks', {})).toEqual({
    result: { scannedFrom: 0, scannedThrough: 21, found: [], nextSequence: 3 }
  })
  expect(readSequences()).toEqual([0, ...range(2, 21)])
  expect((await page('noir_listTasks', {})).result.tasks.map(task => task.taskSequence)).toEqual([
    2, 1
  ])
})

test('only a search from the first task number that read the chain counts as done', async () => {
  const { bsc, page } = restoredWallet()
  const store = new ChromeTaskPeaStore()
  bsc.state.accountsDown = true
  await page('noir_recoverTasks', {})
  expect(await store.wasSearched(SCOPE)).toBe(false)
  bsc.state.accountsDown = false
  await page('noir_recoverTasks', { fromSequence: 5 })
  expect(await store.wasSearched(SCOPE)).toBe(false)
  await page('noir_recoverTasks', {})
  expect(await store.wasSearched(SCOPE)).toBe(true)
  // Removing the account forgets it, so a restored account is searched again.
  await store.removeAccount(SCOPE.keyDomainId, SCOPE.accountId)
  expect(await store.wasSearched(SCOPE)).toBe(false)
})

test('a search that cannot read the chain stores nothing', async () => {
  const { bsc, page, addressOf } = restoredWallet()
  bsc.state.nonces.set(addressOf(1, 0), 1)
  bsc.setBalance(addressOf(1, 0), 19_000_000_000_000_000n)
  bsc.state.accountsDown = true
  expect(await page('noir_recoverTasks', {})).toEqual({
    error: { code: -32603, message: 'Noir Wallet could not complete the request.' }
  })
  expect(await page('noir_listTasks', {})).toEqual({ result: { tasks: [] } })
  expect(
    (await page('noir_provisionPeaBatch', { scene: 'meme', legs: ['evm'] })).result
  ).toMatchObject({ taskSequence: 0 })
})

test('a search the wallet refuses tells the page why, in the wallet’s words', async () => {
  // The active account has Solana enabled but not BSC.
  const { page, readSequences } = restoredWallet({ account: { families: ['solana'] } })
  expect(await page('noir_recoverTasks', {})).toEqual({
    error: { code: 4100, message: 'Select a recovery phrase account with BSC enabled' }
  })
  expect(readSequences()).toEqual([])
})

test('a new batch passes over task numbers another device used, and finds its batches', async () => {
  const { bsc, page, opened, addressOf } = restoredWallet()
  bsc.state.nonces.set(addressOf(0, 0), 2)
  bsc.state.nonces.set(addressOf(1, 0), 1)
  bsc.setBalance(addressOf(1, 0), 19_000_000_000_000_000n)
  expect(
    (await page('noir_provisionPeaBatch', { scene: 'meme', legs: ['evm', 'evm'] })).result
  ).toMatchObject({
    taskSequence: 2,
    legs: [{ address: addressOf(2, 0) }, { address: addressOf(2, 1) }]
  })
  expect(
    (await page('noir_listTasks', {})).result.tasks.map(task => [task.taskSequence, task.status])
  ).toEqual([
    [2, 'created'],
    [1, 'paused']
  ])
  expect(opened.every(([kind]) => kind === 'unlock')).toBe(true)
})

test('a batch made on the restored device before searching becomes the task found at its number', async () => {
  const { now, bsc, page, addressOf } = restoredWallet()
  const made = (await page('noir_provisionPeaBatch', { scene: 'meme', legs: ['evm', 'evm'] }))
    .result
  expect(made).toMatchObject({ taskSequence: 0 })
  // The first device then funds its own task 0, of four addresses; the first still holds BNB.
  bsc.state.nonces.set(addressOf(0, 0), 1)
  bsc.setBalance(addressOf(0, 0), 19_000_000_000_000_000n)
  bsc.state.nonces.set(addressOf(0, 3), 1)
  expect(
    (await page('noir_fundTaskFromShield', { taskSequence: 0, totalRaw: '40000000000000000' }))
      .error
  ).toMatchObject({
    code: 4100,
    message: expect.stringContaining('These addresses are already in use')
  })

  now.value += 60_000
  expect((await page('noir_recoverTasks', {})).result).toMatchObject({
    found: [0],
    nextSequence: 1
  })
  const [task] = (await page('noir_listTasks', {})).result.tasks
  expect(task).toMatchObject({
    taskSequence: 0,
    scene: 'meme',
    createdAt: 5_000_000,
    status: 'paused',
    recoveredAt: now.value
  })
  expect(task.legs.map(leg => leg.address)).toEqual([0, 1, 2, 3].map(leg => addressOf(0, leg)))
})

test('continuing a recovered task opens no window and moves nothing', async () => {
  const { bsc, page, opened, addressOf, shieldFake } = restoredWallet()
  bsc.state.nonces.set(addressOf(0, 0), 1)
  bsc.setBalance(addressOf(0, 0), 19_000_000_000_000_000n)
  await page('noir_recoverTasks', {})
  opened.length = 0
  const { result } = await page('noir_continueTask', { taskSequence: 0 })
  expect(result).toMatchObject({ status: 'ready', legs: [{ delivery: 'none', unwind: 'idle' }] })
  expect(result.pause).toBeUndefined()
  expect(opened.filter(([kind]) => kind !== 'unlock')).toEqual([])
  expect([bsc.state.signed, shieldFake.withdrawInputs]).toEqual([[], []])
})

test('returning a recovered task sells back the named tokens its addresses hold, then sends the BNB', async () => {
  const { now, bsc, runner, page, opened, addressOf } = restoredWallet()
  const bought = evmAddress('bought-on-the-first-device')
  const never = evmAddress('never-bought')
  bsc.state.tokens.set(bought, { graduated: true })
  for (const legIndex of [0, 1]) {
    bsc.state.nonces.set(addressOf(0, legIndex), 1)
    bsc.setBalance(addressOf(0, legIndex), 19_000_000_000_000_000n)
  }
  bsc.state.tokenBalances.set(`${bought}:${addressOf(0, 0)}`, 500_000_000_000_000n)
  await page('noir_recoverTasks', {})
  opened.length = 0

  expect(
    await page('noir_returnTaskToShield', { taskSequence: 0, sellTokens: ['0x1234'] })
  ).toEqual({ error: { code: -32602, message: 'Invalid noir_returnTaskToShield params.' } })
  const { result } = await page('noir_returnTaskToShield', {
    taskSequence: 0,
    sellTokens: [never, bought.toUpperCase().replace('0X', '0x')]
  })
  // The window names only the token an address holds, and says the task was found on chain, so
  // it can warn that tokens nobody named stay behind.
  expect(opened.filter(([kind]) => kind === 'approveFunding')).toEqual([
    [
      'approveFunding',
      expect.objectContaining({
        phase: 'return',
        recovered: true,
        legs: [0, 1].map(legIndex => ({ legIndex, address: addressOf(0, legIndex) })),
        sellTokens: [bought]
      })
    ]
  ])
  expect(result.status).toBe('returning')
  // The addresses start their return a gap apart, as any task's do.
  expect(result.legs.filter(leg => leg.returnAfter > now.value)).toHaveLength(1)

  // The address holding the token sells it back before its BNB goes to Shield.
  const funding = (await page('noir_getTaskFunding', { taskSequence: 0 })).result
  expect(funding.legs.map(leg => leg.holdings.tokens.map(token => token.mint))).toEqual([
    [bought],
    []
  ])
  now.value += 4 * 60_000
  await runner.tick()
  const legs = (await runner.get((await runner.list())[0].loop.loopId)).loop.legs
  expect(legs[0].pending).toMatchObject({ kind: 'approve', mint: bought })
  expect(legs[1].pending).toMatchObject({ kind: 'sweep' })
})

test('the trades of one token read where it trades once, and again once it has moved', async () => {
  const bsc = fakeBsc()
  const token = evmAddress('venue-token')
  bsc.state.tokens.set(token, {})
  const legs = ['venue-leg-1', 'venue-leg-2', 'venue-leg-3'].map(evmAddress)
  for (const leg of legs) bsc.setBalance(leg, 10n ** 18n)
  let venueReads = 0
  const getTokenInfo = encodeFunctionData({
    abi: FOUR_MEME_ABI,
    functionName: 'getTokenInfo',
    args: [token]
  })
  const port = {
    ...bsc.port,
    call: async (to, data, block) => {
      if (to === FOUR_MEME_BSC.helper3 && data === getTokenInfo) venueReads += 1
      return bsc.port.call(to, data, block)
    }
  }
  let clock = 1_000_000
  const venues = createTokenVenueCache(() => clock)
  const buy = leg =>
    planEvmTrade(
      port,
      { side: 'buy', token, leg, amountIn: '1000000000000000', slippageBps: 100, nowMs: clock },
      venues
    )
  expect(await buy(legs[0])).toMatchObject({ route: 'four.meme' })
  expect(await buy(legs[1])).toMatchObject({ route: 'four.meme' })
  expect(venueReads).toBe(1)
  // It graduates: the buy on the curve it was read on fails, so it is read again and bought there.
  bsc.state.tokens.set(token, { graduated: true })
  expect(await buy(legs[2])).toMatchObject({ route: 'pancakeswap-v2' })
  expect(venueReads).toBe(2)
  // A refusal on a venue that has not moved is the trade's own.
  bsc.state.tokens.set(token, { graduated: true, unsellable: true })
  await expect(buy(legs[0])).rejects.toThrow('Selling this token right after buying it fails')
  expect(venueReads).toBe(3)
  clock += TOKEN_VENUE_TTL_MS
  bsc.state.tokens.set(token, { graduated: true })
  await buy(legs[0])
  expect(venueReads).toBe(4)
})

// The account's Zcash funds: 1Click swaps ZEC into BNB sent straight to a task address.
function fakeZcash(now) {
  const quotes = new Map()
  const sent = []
  const statuses = new Map()
  const failSends = { value: false }
  // About 1.43 BNB per ZEC: zatoshi to wei, never a round amount.
  const bnbFor = zatoshi => BigInt(zatoshi) * 14_300_000_007n
  const port = {
    quote: async input => {
      const out = bnbFor(input.amountRaw)
      const quote = {
        quoteId: `zq${quotes.size}`,
        amountRaw: input.amountRaw,
        expectedOutputRaw: out.toString(),
        minimumOutputRaw: ((out * 99n) / 100n).toString(),
        expiresAt: now.value + 600_000,
        feeRaw: '15000'
      }
      quotes.set(quote.quoteId, { ...quote, input })
      return quote
    },
    send: async (_scope, quoteId) => {
      if (failSends.value) throw new Error('The Zcash transaction was not sent.')
      sent.push(quoteId)
    },
    status: async (_scope, quoteId) =>
      statuses.get(quoteId) ?? { state: 'pending', expiresAt: quotes.get(quoteId).expiresAt }
  }
  return { port, quotes, sent, statuses, failSends }
}

// 1Click pays a task address: its balance rises in one block, which the status names.
function payOut(bsc, zcash, quoteId, address, received) {
  const block = bsc.setBalance(address, (bsc.state.balances.get(address) ?? 0n) + received)
  const hash = evmHash(`zcash-payout:${quoteId}`)
  bsc.state.receipts.set(hash, { status: 'success', blockNumber: block, feeRaw: '0' })
  zcash.statuses.set(quoteId, {
    state: 'success',
    destinationHash: hash,
    expiresAt: zcash.quotes.get(quoteId).expiresAt
  })
  return hash
}

test('a one-address BSC task is funded from the Zcash account and returns to Shield as ZEC', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const { shield, withdrawInputs } = bscShield(now)
  const zcash = fakeZcash(now)
  const runner = service({ tasks, bsc, now, shield, zcash: zcash.port })
  const address = tasks.task.legs[0].address

  const { view, quote } = await runner.createZcashReview({
    taskSequence: 9,
    amountRaw: '3000000',
    evmPay: 'zec'
  })
  const loopId = view.loop.loopId
  // The swap pays the task address itself, in BNB.
  expect(zcash.quotes.get(quote.quoteId).input).toMatchObject({
    recipient: address,
    amountRaw: '3000000',
    destination: BNB
  })
  expect(view.loop).toMatchObject({
    zcashQuoteId: quote.quoteId,
    shieldAsset: SHIELD_ZEC,
    principal: BNB,
    evmPay: 'zec'
  })
  expect(view.loop.legs[0].deliveries[0]).toMatchObject({
    amountRaw: '3000000',
    expectedOutputRaw: quote.expectedOutputRaw,
    minimumOutputRaw: quote.minimumOutputRaw
  })
  expect(zcash.sent).toEqual([])

  // Approving sends the ZEC at once; nothing leaves Shield.
  await runner.approve(loopId, view.loop.reviewFingerprint)
  expect(zcash.sent).toEqual([quote.quoteId])
  await runner.tick()
  let loop = (await runner.get(loopId)).loop
  const delivery = loop.legs[0].deliveries[0]
  expect(delivery.state).toBe('submitted')
  expect(delivery.attempts[0]).toMatchObject({ fundingPlanId: `zcash:${quote.quoteId}` })
  expect(delivery.attempts[0].submittedAt).toBe(now.value)
  expect(withdrawInputs).toEqual([])

  const received = BigInt(quote.expectedOutputRaw) - 7n
  const hash = payOut(bsc, zcash, quote.quoteId, address, received)
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  expect(loop.legs[0].deliveries[0].state).toBe('arrived')
  expect(loop.legs[0].deliveries[0].attempts[0]).toMatchObject({
    transactionHash: hash,
    receivedRaw: received.toString()
  })
})

test('ZEC 1Click could not deliver, or that was never sent, is not sent again', async () => {
  const now = { value: 5_000_000 }
  const bsc = fakeBsc()
  const zcash = fakeZcash(now)

  const refunded = service({
    tasks: evmTasks(1),
    bsc,
    now,
    shield: bscShield(now).shield,
    zcash: zcash.port
  })
  const first = await refunded.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
  await refunded.approve(first.view.loop.loopId, first.view.loop.reviewFingerprint)
  zcash.statuses.set(first.quote.quoteId, { state: 'refunded', expiresAt: now.value + 600_000 })
  await refunded.tick()
  let loop = (await refunded.get(first.view.loop.loopId)).loop
  expect(loop.legs[0].deliveries[0]).toMatchObject({ state: 'refunded' })
  expect(loop.legs[0].deliveries[0].attempts).toHaveLength(1)
  await refunded.tick()
  expect(zcash.sent).toEqual([first.quote.quoteId])

  zcash.failSends.value = true
  const unsent = service({
    tasks: evmTasks(1),
    bsc,
    now,
    shield: bscShield(now).shield,
    zcash: zcash.port
  })
  const second = await unsent.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
  await expect(
    unsent.approve(second.view.loop.loopId, second.view.loop.reviewFingerprint)
  ).rejects.toThrow('The Zcash transaction was not sent.')
  loop = (await unsent.get(second.view.loop.loopId)).loop
  expect(loop.legs[0].deliveries[0]).toMatchObject({ state: 'refunded' })
  expect(loop.legs[0].deliveries[0].attempts[0]).toMatchObject({ failureStatus: 'NOT_SENT' })
})

test('only a fresh one-address task is funded from Zcash, and only a build with Zcash funds', async () => {
  const now = { value: 5_000_000 }
  const bsc = fakeBsc()
  const zcash = fakeZcash(now)
  const wide = service({
    tasks: evmTasks(2),
    bsc,
    now,
    shield: bscShield(now).shield,
    zcash: zcash.port
  })
  await expect(wide.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })).rejects.toThrow(
    'Only a task whose legs are all active BSC addresses can be funded'
  )
  const without = service({ tasks: evmTasks(1), bsc, now, shield: bscShield(now).shield })
  await expect(
    without.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
  ).rejects.toThrow('Funding a task from Zcash is unavailable in this wallet build')

  // Without the token list there is nothing to swap into: refused in words the page can show.
  for (const missing of ['nativeAsset', 'shieldZecAsset']) {
    const unlisted = service({
      tasks: evmTasks(1),
      bsc: { ...bsc, port: { ...bsc.port, [missing]: async () => null } },
      now,
      shield: bscShield(now).shield,
      zcash: zcash.port
    })
    await expect(
      unlisted.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
    ).rejects.toMatchObject({
      name: 'TaskRefusedError',
      message: 'Token list is temporarily unavailable. Please try again shortly.'
    })
  }
  expect(zcash.quotes.size).toBe(0)
})

test('a top-up whose Zcash transaction expired unmined fails at once, and another can follow', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const zcash = fakeZcash(now)
  const runner = service({ tasks, bsc, now, shield: bscShield(now).shield, zcash: zcash.port })
  const { view, quote } = await runner.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
  const loopId = view.loop.loopId
  await runner.approve(loopId, view.loop.reviewFingerprint)
  payOut(bsc, zcash, quote.quoteId, tasks.task.legs[0].address, BigInt(quote.expectedOutputRaw))
  await runner.tick()

  const first = await runner.quoteTopUp({ taskSequence: 9, legIndex: 0, amountRaw: '1000000' })
  await runner.topUp(loopId, 0, first.quote.quoteId)
  await runner.tick()
  expect((await runner.get(loopId)).loop.legs[0].topUps[0].outcome).toBeUndefined()

  zcash.statuses.set(first.quote.quoteId, { state: 'expired', expiresAt: now.value + 600_000 })
  await runner.tick()
  expect((await runner.get(loopId)).loop.legs[0].topUps[0]).toMatchObject({
    outcome: 'failed',
    failureStatus: 'EXPIRED'
  })
  const second = await runner.quoteTopUp({ taskSequence: 9, legIndex: 0, amountRaw: '1000000' })
  await runner.topUp(loopId, 0, second.quote.quoteId)
  expect(zcash.sent.at(-1)).toBe(second.quote.quoteId)
})

test('ZEC counts as never sent only once its transaction expired and 1Click saw no deposit', async () => {
  const account = {
    network: 'mainnet',
    walletId: 'wallet',
    accountId: 'account',
    accountKey: 'mainnet_wallet_account',
    shieldedAddress: 'u1account'
  }
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'account' }
  const state = { oneClick: 'PENDING_DEPOSIT', expired: false }
  const port = createTaskZcashFundingPort({
    readAccount: async () => account,
    getSwap: async () => ({ quoteBinding: {}, depositAddress: 't1deposit', expiresAt: 9 }),
    readStatus: async () => (state.oneClick ? { status: state.oneClick } : null),
    sendExpired: async (_account, address) => address === 't1deposit' && state.expired
  })
  const read = async () => (await port.status(scope, 'zq')).state

  expect(await read()).toBe('pending')
  state.expired = true
  expect(await read()).toBe('expired')
  // 1Click could not be asked, or already works on a deposit.
  for (const oneClick of [null, 'KNOWN_DEPOSIT_TX', 'PROCESSING']) {
    state.oneClick = oneClick
    expect(await read()).toBe('pending')
  }
  state.oneClick = 'SUCCESS'
  expect(await read()).toBe('success')
})

test('a task address that trades is topped up from Zcash, withdraws to Shield and keeps trading', async () => {
  const now = { value: 5_000_000 }
  const tasks = evmTasks(1)
  const bsc = fakeBsc()
  const { shield, deposits, depositInputs } = bscShield(now)
  const zcash = fakeZcash(now)
  const runner = service({ tasks, bsc, now, shield, zcash: zcash.port })
  const address = tasks.task.legs[0].address

  const { view, quote } = await runner.createZcashReview({ taskSequence: 9, amountRaw: '3000000' })
  const loopId = view.loop.loopId
  await runner.approve(loopId, view.loop.reviewFingerprint)
  payOut(bsc, zcash, quote.quoteId, address, BigInt(quote.expectedOutputRaw))
  await runner.tick()

  // More ZEC to the same address while it trades.
  const topUp = await runner.quoteTopUp({ taskSequence: 9, legIndex: 0, amountRaw: '1000000' })
  expect(zcash.quotes.get(topUp.quote.quoteId).input.recipient).toBe(address)
  await expect(runner.topUp(loopId, 0, 'zq-unknown')).rejects.toThrow(
    'The top-up quote is unavailable; review it again'
  )
  await runner.topUp(loopId, 0, topUp.quote.quoteId)
  expect(zcash.sent).toEqual([quote.quoteId, topUp.quote.quoteId])
  let loop = (await runner.get(loopId)).loop
  expect(loop.legs[0].topUps).toEqual([
    {
      quoteId: topUp.quote.quoteId,
      amountRaw: '1000000',
      expectedOutputRaw: topUp.quote.expectedOutputRaw,
      minimumOutputRaw: topUp.quote.minimumOutputRaw,
      sentAt: now.value
    }
  ])
  // A top-up on its way holds a withdrawal back.
  await expect(runner.withdraw(loopId, [0])).rejects.toThrow('still has funding or a transaction')
  const added = BigInt(topUp.quote.expectedOutputRaw)
  payOut(bsc, zcash, topUp.quote.quoteId, address, added)
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  expect(loop.legs[0].topUps[0]).toMatchObject({
    outcome: 'arrived',
    receivedRaw: added.toString()
  })

  // Withdrawing keeps the address and gas to sell what it bought.
  await runner.withdraw(loopId, [0])
  loop = (await runner.get(loopId)).loop
  expect(loop.stage).toBe('funding')
  expect(loop.legs[0].unwind).toEqual({ state: 'active', deposits: [], keep: true })
  await expect(
    runner.trade({
      taskSequence: 9,
      legIndex: 0,
      inputMint: null,
      outputMint: FOUR_MEME_BSC.zec,
      amountIn: '1000',
      slippageBps: 100
    })
  ).rejects.toThrow('withdrawing to Shield')
  await runner.tick()
  const sweep = bsc.state.signed.at(-1)
  const balance = bsc.state.balances.get(address)
  const kept = 4_000_000n * GAS_PRICE
  expect(BigInt(sweep.transaction.value)).toBe(balance - 21_000n * GAS_PRICE - kept)
  expect(depositInputs.at(-1)).toMatchObject({
    destination: { assetId: SHIELD_ZEC.assetId, protocolAssetId: SHIELD_ZEC.protocolAssetId }
  })
  const mined = bsc.setBalance(address, kept)
  bsc.state.receipts.set(sweep.hash, {
    status: 'success',
    blockNumber: mined,
    feeRaw: (21_000n * GAS_PRICE).toString()
  })
  await runner.tick()
  const depositId = [...deposits.keys()].at(-1)
  Object.assign(deposits.get(depositId), { phase: 'ready', settledOutputRaw: '2900000' })
  // The pass that sees the deposit settled ends the withdrawal.
  await runner.tick()
  loop = (await runner.get(loopId)).loop
  // Done: the address is idle again, not retired, and can be topped up.
  expect(loop.stage).toBe('funding')
  expect(loop.legs[0].unwind).toEqual({ state: 'idle', deposits: [] })
  expect(tasks.task.legs[0].state).toBe('active')
  // What it moved stays readable, and survives being stored.
  expect(loop.legs[0].lastWithdrawal).toEqual({
    signature: sweep.hash,
    amountRaw: sweep.transaction.value,
    settledOutputRaw: '2900000',
    settledAt: now.value
  })
  expect(parseTaskFundingLoop(JSON.parse(JSON.stringify(loop)))).toEqual(loop)
  await expect(
    runner.quoteTopUp({ taskSequence: 9, legIndex: 0, amountRaw: '1000000' })
  ).resolves.toMatchObject({ quote: { amountRaw: '1000000' } })
})

test('a trade without a task address goes to the one holding the most of what it spends or sells', async () => {
  const { runner, tasks, bsc } = await fundedBscLegs(2)
  const [first, second] = tasks.task.legs.map(leg => leg.address)
  bsc.setBalance(first, 10n ** 16n)
  bsc.setBalance(second, 3n * 10n ** 16n)
  await expect(runner.pickTradeLeg(9, 'buy', FOUR_MEME_BSC.zec)).resolves.toBe(1)
  bsc.setBalance(first, 5n * 10n ** 16n)
  await expect(runner.pickTradeLeg(9, 'buy', FOUR_MEME_BSC.zec)).resolves.toBe(0)
  const token = '0x00000000000000000000000000000000000c0ffe'
  bsc.state.tokenBalances.set(`${token}:${second}`, 5n * 10n ** 18n)
  bsc.state.tokenBalances.set(`${token}:${first}`, 10n ** 18n)
  await expect(runner.pickTradeLeg(9, 'sell', token)).resolves.toBe(1)
  await expect(
    runner.pickTradeLeg(9, 'sell', '0x00000000000000000000000000000000000beef0')
  ).rejects.toThrow('No task address holds this token')
})
