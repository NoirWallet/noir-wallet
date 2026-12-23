// BSC task legs trade meme tokens. The wallet builds every trade itself and runs it from the leg on
// one pinned block before anything is signed: the minimum it signs bounds what actually reaches the
// leg, after the token's own transfer tax, and a buy goes ahead only if selling the tokens straight
// back works and returns most of what it spent.
//
// Tokens still on their bonding curve trade where they launched: four.meme tokens through
// TokenManager2 or its helper, tokens from four.meme's 4Gacha template through its 4Gacha trading
// contract, and Flap tokens through Flap's Portal. Tokens that have graduated trade on PancakeSwap
// V2 against what they are priced in.
//
// A task pays in BNB or in bnbZEC. A BNB task trades tokens priced in BNB or in USDT, paying and
// being paid in BNB and swapping through USDT inside the same transaction, so its legs hold BNB, the
// tokens they bought, and at most the USDT four.meme refunds from a curve buy. A ZEC task trades Flap
// tokens priced in ZEC: its legs swap their BNB into bnbZEC on PancakeSwap V3 once funded, keeping
// enough BNB for gas, pay and are paid in bnbZEC, and swap it back to BNB before they return.

import {
  decodeAbiParameters,
  decodeFunctionData,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
  parseAbiParameters,
  type Hex
} from 'viem'

export const FOUR_MEME_BSC = Object.freeze({
  helper3: '0xf251f83e40a78868fcfa3fa4599dad6494e46034',
  tokenManager2: '0x5c952063c7fc8610ffdb798152d69f0b9550762b',
  // Trades tokens from four.meme's 4Gacha template while they are on their curve.
  gacha: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3',
  pancakeRouter: '0x10ed43c718714eb63d5aa57b78b54704e256024e',
  pancakeFactory: '0xca143ce32fe78f1f7019d7d551a6402fc5350c73',
  wbnb: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
  // BSC-USD: the one token besides BNB that the wallet trades four.meme tokens priced in.
  usdt: '0x55d398326f99059ff775485246999027b3197955',
  // Binance-Peg Zcash (bnbZEC), 18 decimals: what a ZEC task pays with.
  zec: '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb',
  // Flap's Portal, which trades Flap tokens on their curve.
  flapPortal: '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0',
  // PancakeSwap V3's SwapRouter and QuoterV2, where a ZEC task's legs swap BNB and bnbZEC.
  pancakeV3Router: '0x1b81d678ffb9c0263b24a97847620c99d213eb14',
  pancakeV3Quoter: '0xb048bbc1ee6b733fffcfb9e9cef7375518e25997'
})

// The BNB/bnbZEC pool on PancakeSwap V3 with by far the most liquidity: 0.25%.
const ZEC_POOL_FEE = 2_500
// Gas a ZEC task's leg spends at the end swapping bnbZEC back to BNB: an approval and the swap.
const ZEC_RETURN_GAS = 300_000n
// A bnbZEC balance below this is not worth swapping back to BNB and stays behind.
export const EVM_ZEC_RESIDUE_MIN = 10n ** 12n
// Flap tokens whose extension still trades through the Portal's swapExactInput: none, and two
// that only add launch options.
const FLAP_EXTENSIONS: ReadonlySet<string> = new Set([
  `0x${'0'.repeat(64)}`,
  '0xc87a159bf445e83477134d6374216c321695c2f3e23ee3351c8d3df6ec740253',
  '0x9c312f81d9a1b68ba5472ca93c5447d57f897fbf4a8c468b315a67fe8016d1ab'
])
// Flap's token status: trading on its curve, and graduated to PancakeSwap.
const FLAP_TRADING = 1
export const FLAP_GRADUATED = 4

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
// TokenManager2 reverts trades whose amounts are not whole multiples of 1 gwei.
const CURVE_UNIT = 1_000_000_000n
// A token balance below this cannot be sold on the curve; the return leaves it behind.
export const EVM_TOKEN_DUST = CURVE_UNIT
// four.meme refunds in USDT whatever a curve cannot take of a USDT-priced buy, and the return
// sells such USDT back to BNB. Less than a cent is not worth that sale and stays behind.
export const EVM_USDT_RESIDUE_MIN = 10n ** 16n
// The helper swaps a buy's BNB into USDT on its own route, which can get more than the PancakeSwap
// V2 quote the wallet plans with, so a USDT-priced buy must fit on the curve with this much room.
const CURVE_ROOM_PERCENT = 105n
// 4Gacha buys a USDT-priced token for a USDT amount, swaps the BNB sent into it and refunds the
// rest. Asking for a little less than the BNB fetches on PancakeSwap V2 lets the buy through when
// the price moves before it lands.
const GACHA_USDT_FUNDS_PERCENT = 99n
// The payout option of 4Gacha's sale that pays native BNB, whatever the token is priced in.
const GACHA_PAYOUT_BNB = 2n
// A buy goes ahead only if selling straight back returns at least this share of the BNB it spent.
// four.meme's fees and a token's own tax both ways stay well inside it; a token that cannot be
// sold, or whose tax takes most of a trade, does not.
const MIN_ROUND_TRIP_PERCENT = 70n
const SWAP_DEADLINE_SECONDS = 600n
// Gas estimates come from a simulation of the exact transaction; the limit leaves room for the
// state to move before it lands.
export const GAS_HEADROOM_PERCENT = 125n
const MAX_UINT256 = 2n ** 256n - 1n
/** Blocks between the head and the block a plan reads; BSC adds one every second or less. */
export const PINNED_BLOCK_LAG = 2n

export const FLAP_TOKEN_QUERY =
  'function getTokenV8Safe(address token) view returns ((uint8 status, uint256 reserve, uint256 circulatingSupply, uint256 price, uint8 tokenVersion, uint256 r, uint256 h, uint256 k, uint256 dexSupplyThresh, address quoteTokenAddress, bool nativeToQuoteSwapEnabled, bytes32 extensionID, uint256 buyTaxRate, uint256 sellTaxRate, address pool, uint256 progress, uint8 lpFeeProfile, uint8 dexId))'

export const FOUR_MEME_TOKEN_QUERY =
  'function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)'

const abi = parseAbi([
  FOUR_MEME_TOKEN_QUERY,
  'function tryBuy(address token, uint256 amount, uint256 funds) view returns (address tokenManager, address quote, uint256 estimatedAmount, uint256 estimatedCost, uint256 estimatedFee, uint256 amountMsgValue, uint256 amountApproval, uint256 amountFunds)',
  'function trySell(address token, uint256 amount) view returns (address tokenManager, address quote, uint256 funds, uint256 fee)',
  'function buyTokenAMAP(address token, uint256 funds, uint256 minAmount) payable',
  'function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds)',
  'function buyWithEth(uint256 origin, address token, address to, uint256 funds, uint256 minAmount) payable',
  'function sellForEth(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)',
  'function sell(address token, uint256 amount, uint256 minFunds, uint256 payout, bytes data)',
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function getPair(address tokenA, address tokenB) view returns (address pair)',
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  FLAP_TOKEN_QUERY,
  'function nftGate(address token) view returns (address)',
  'function quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256)',
  'function swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) payable returns (uint256)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
  'function unwrapWETH9(uint256 amountMinimum, address recipient) payable',
  'function multicall(bytes[] data) payable returns (bytes[] results)',
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)'
])

// 4Gacha's buy that takes BNB along, buy(address,uint256,uint256,uint256,bytes) by its arguments;
// its name is not published, so it is encoded by selector.
const GACHA_BUY_SELECTOR = '0x995ee6da'
const gachaBuyParameters = parseAbiParameters(
  'address token, uint256 funds, uint256 minAmount, uint256 option, bytes data'
)
// 4Gacha's tokens(address) record: its fourth word is the token itself, its tenth what the token
// is priced in. It reads the same before and after graduation.
const GACHA_TOKENS_SELECTOR = '0xe4860339'

/** One call of a simulation, as it ran. */
export interface EvmSimulatedCall {
  readonly success: boolean
  readonly returnData: string
  readonly gasUsed: bigint
  // Wei the call paid to the simulated sender.
  readonly nativeIn: bigint
}

/** The node could not run a simulation at all, unlike a call in it that reverted. */
export class EvmSimulationUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvmSimulationUnavailableError'
  }
}

/**
 * A trade the wallet will not send, for a reason the person can act on. The message is the
 * wallet's own wording and never quotes a node or a token contract, so a page may show it.
 */
export class EvmTradeRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvmTradeRefusedError'
  }
}

/** Read-only calls the planner makes. */
export interface EvmCallPort {
  // Against the latest block unless one is given.
  call(to: string, data: string, block?: bigint): Promise<string>
  // Fails with EvmSimulationUnavailableError when no node could run the estimate.
  estimateGas(
    transaction: Readonly<{ from: string; to: string; value: string; data: string }>
  ): Promise<string>
  blockNumber(): Promise<bigint>
  /**
   * Runs calls from one sender on top of a block, as eth_simulateV1 does and without fees. Each
   * group runs in a block of its own, one after another, and every call sees the calls before it.
   */
  simulate(
    input: Readonly<{
      from: string
      block: bigint
      blocks: readonly (readonly EvmCallPlan[])[]
    }>
  ): Promise<readonly (readonly EvmSimulatedCall[])[]>
}

export type EvmTradeRoute = 'four.meme' | 'flap' | 'pancakeswap-v2' | 'pancakeswap-v3'

/** What a task's buys spend and its sales bring back: BNB, or bnbZEC on a ZEC task. */
export type EvmPayAsset = 'bnb' | 'zec'

export interface EvmCallPlan {
  readonly to: string
  readonly value: string
  readonly data: string
}

export interface EvmTradePlan extends EvmCallPlan {
  readonly route: EvmTradeRoute
  readonly side: 'buy' | 'sell'
  readonly token: string
  // What the leg spends, rounded to what the route takes: the pay asset's smallest unit for a buy,
  // token units for a sell.
  readonly amountIn: string
  // What reached the leg when the trade ran in simulation: tokens for a buy, the pay asset for a
  // sale.
  readonly outAmount: string
  readonly minAmountOut: string
  // The contract the leg must let take what it spends: the token on a sale, bnbZEC on a ZEC buy.
  readonly spender: string | null
  // A buy: the gas the leg's approval and sale of these tokens used in simulation.
  readonly saleGas?: string
  // The gas this trade used in simulation; absent when the node could not simulate it.
  readonly gasUsed?: string
  // What the leg lets `spender` take, read at the head while the trade was planned, since an
  // approval that just landed may be newer than the block the plan reads.
  readonly allowance?: string
  // A buy: the gas limit for this exact call from the leg, estimated at the head while the sale
  // back was simulated; absent when the leg must approve first.
  readonly gasLimit?: string
}

export type EvmTradeInput = Readonly<{
  side: 'buy' | 'sell'
  token: string
  leg: string
  amountIn: string
  slippageBps: number
  nowMs: number
  // What a buy spends: BNB unless the task pays in bnbZEC. A sale is paid in what the token is
  // priced in.
  pay?: EvmPayAsset
}>

function hex(value: string): Hex {
  if (!/^0x[0-9a-fA-F]*$/.test(value)) throw new Error('Call data is invalid')
  return value as Hex
}

async function read<T>(
  port: EvmCallPort,
  to: string,
  functionName: string,
  args: readonly unknown[],
  block?: bigint
): Promise<T> {
  const data = encodeFunctionData({ abi, functionName, args } as never)
  const result = await port.call(to, data, block)
  try {
    return decodeFunctionResult({ abi, functionName, data: hex(result) } as never) as T
  } catch {
    // The decoder's own message quotes what the node returned.
    throw new Error(`The answer to ${functionName} cannot be read`)
  }
}

function withSlippage(amount: bigint, slippageBps: number): bigint {
  return (amount * BigInt(10_000 - slippageBps)) / 10_000n
}

function swapDeadline(nowMs: number): bigint {
  return BigInt(Math.floor(nowMs / 1_000)) + SWAP_DEADLINE_SECONDS
}

export function normalizeEvmToken(token: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(token)) throw new Error('Token address is invalid')
  const normalized = token.toLowerCase()
  if (
    (Object.values(FOUR_MEME_BSC) as readonly string[]).includes(normalized) ||
    normalized === ZERO_ADDRESS
  ) {
    throw new Error('Token address is invalid')
  }
  return normalized
}

// ---- Where a token trades ----------------------------------------------------------------------

export interface TokenVenue {
  readonly route: 'four.meme' | 'flap' | 'pancakeswap-v2'
  // Whose contract trades the token while it is on its curve.
  readonly curve: 'token-manager-2' | '4gacha' | 'flap'
  // What the token is priced in. A BNB task pays BNB for tokens priced in BNB or USDT; a ZEC task
  // pays bnbZEC for tokens priced in it.
  readonly quote: 'bnb' | 'usdt' | 'zec'
}

const NOT_SUPPORTED = 'The wallet trades four.meme and Flap tokens only'
const UNSUPPORTED_QUOTE = 'Only four.meme tokens priced in BNB or USDT are supported'

async function readTokenVenue(
  port: EvmCallPort,
  token: string,
  block?: bigint
): Promise<TokenVenue> {
  let info: readonly [bigint, string, string, ...unknown[]] | null = null
  try {
    info = await read(port, FOUR_MEME_BSC.helper3, 'getTokenInfo', [token], block)
  } catch {
    // The helper refuses contracts it does not know, which 4Gacha or Flap may still trade.
  }
  // The helper answers zeros for a token its curve never launched, 4Gacha's among them.
  if (!info || info[0] === 0n || info[1].toLowerCase() === ZERO_ADDRESS) {
    const [gacha, flap] = await Promise.all([
      readGachaVenue(port, token, block),
      readFlapVenue(port, token, block)
    ])
    const venue = gacha ?? flap
    if (!venue) throw new EvmTradeRefusedError(NOT_SUPPORTED)
    return venue
  }
  const [version, tokenManager, quote] = info
  if (version !== 2n || tokenManager.toLowerCase() !== FOUR_MEME_BSC.tokenManager2) {
    throw new EvmTradeRefusedError(
      'This four.meme token uses an older trading contract the wallet does not support'
    )
  }
  const priced =
    quote.toLowerCase() === ZERO_ADDRESS
      ? 'bnb'
      : quote.toLowerCase() === FOUR_MEME_BSC.usdt
        ? 'usdt'
        : null
  if (!priced) throw new EvmTradeRefusedError(UNSUPPORTED_QUOTE)
  // A PancakeSwap pair can exist before graduation; only four.meme's flag moves the token there.
  const liquidityAdded = info[11] === true
  return {
    curve: 'token-manager-2',
    quote: priced,
    route: liquidityAdded ? 'pancakeswap-v2' : 'four.meme'
  }
}

function abiWords(data: string): readonly string[] {
  return hex(data).slice(2).match(/.{64}/g) ?? []
}

function wordAddress(word: string | undefined): string {
  return `0x${(word ?? '').slice(24)}`.toLowerCase()
}

// Null when 4Gacha does not know the token.
async function readGachaVenue(
  port: EvmCallPort,
  token: string,
  block?: bigint
): Promise<TokenVenue | null> {
  let record: readonly string[]
  try {
    record = abiWords(
      await port.call(
        FOUR_MEME_BSC.gacha,
        GACHA_TOKENS_SELECTOR + token.slice(2).padStart(64, '0'),
        block
      )
    )
  } catch {
    return null
  }
  if (record.length < 10 || wordAddress(record[3]) !== token) return null
  const quote = wordAddress(record[9])
  const priced = quote === FOUR_MEME_BSC.wbnb ? 'bnb' : quote === FOUR_MEME_BSC.usdt ? 'usdt' : null
  if (!priced) throw new EvmTradeRefusedError(UNSUPPORTED_QUOTE)
  // 4Gacha's record does not tell a graduated token apart; its liquidity in PancakeSwap V2 does.
  const graduated = await hasPancakeLiquidity(port, token, quote, block)
  return { curve: '4gacha', quote: priced, route: graduated ? 'pancakeswap-v2' : 'four.meme' }
}

type FlapTokenState = Readonly<{
  status: number
  quoteTokenAddress: string
  extensionID: string
}>

// Null when Flap's Portal does not know the token.
async function readFlapVenue(
  port: EvmCallPort,
  token: string,
  block?: bigint
): Promise<TokenVenue | null> {
  let state: FlapTokenState
  try {
    state = await read<FlapTokenState>(
      port,
      FOUR_MEME_BSC.flapPortal,
      'getTokenV8Safe',
      [token],
      block
    )
  } catch {
    return null
  }
  if (state.status === 0) return null
  const quote = state.quoteTokenAddress.toLowerCase()
  const priced = quote === ZERO_ADDRESS ? 'bnb' : quote === FOUR_MEME_BSC.zec ? 'zec' : null
  if (!priced) {
    throw new EvmTradeRefusedError('Only Flap tokens priced in BNB or ZEC are supported')
  }
  // Flap's migrator pairs a graduated token with what it is priced in on PancakeSwap V2.
  if (state.status === FLAP_GRADUATED) {
    return { curve: 'flap', quote: priced, route: 'pancakeswap-v2' }
  }
  if (state.status !== FLAP_TRADING) {
    throw new EvmTradeRefusedError('This Flap token is not trading')
  }
  if (!FLAP_EXTENSIONS.has(state.extensionID.toLowerCase())) {
    throw new EvmTradeRefusedError('This Flap token uses an extension the wallet does not support')
  }
  const gate = await read<string>(port, FOUR_MEME_BSC.flapPortal, 'nftGate', [token], block)
  if (gate.toLowerCase() !== ZERO_ADDRESS) {
    throw new EvmTradeRefusedError('This Flap token sells only to holders of its NFT')
  }
  return { curve: 'flap', quote: priced, route: 'flap' }
}

/** A task trades only tokens priced in what it pays with. */
function assertPays(venue: TokenVenue, pay: EvmPayAsset): void {
  if (pay === 'zec' && venue.quote !== 'zec') {
    throw new EvmTradeRefusedError('A ZEC task trades only tokens priced in ZEC')
  }
  if (pay === 'bnb' && venue.quote === 'zec') {
    throw new EvmTradeRefusedError('This token is priced in ZEC; trade it from a ZEC task')
  }
}

async function hasPancakeLiquidity(
  port: EvmCallPort,
  token: string,
  quote: string,
  block?: bigint
): Promise<boolean> {
  const pair = await read<string>(
    port,
    FOUR_MEME_BSC.pancakeFactory,
    'getPair',
    [token, quote],
    block
  )
  if (pair.toLowerCase() === ZERO_ADDRESS) return false
  const [reserve0, reserve1] = await read<readonly [bigint, bigint, number]>(
    port,
    pair,
    'getReserves',
    [],
    block
  )
  return reserve0 > 0n && reserve1 > 0n
}

async function quotePancake(
  port: EvmCallPort,
  amountIn: bigint,
  path: readonly Hex[],
  block?: bigint
): Promise<bigint> {
  const amounts = await read<readonly bigint[]>(
    port,
    FOUR_MEME_BSC.pancakeRouter,
    'getAmountsOut',
    [amountIn, path],
    block
  )
  const outAmount = amounts.at(-1) ?? 0n
  if (outAmount === 0n) {
    throw new EvmTradeRefusedError('PancakeSwap has no liquidity for this trade')
  }
  return outAmount
}

// ---- The calls ----------------------------------------------------------------------------------

interface TradeCall {
  readonly route: EvmTradeRoute
  readonly to: string
  readonly value: bigint
  // What the leg spends, rounded to what the route takes: the pay asset for a buy, the token for a
  // sale.
  readonly amountIn: bigint
  // The contract what the leg spends must be approved for: the token on a sale, bnbZEC on a ZEC
  // buy.
  readonly spender: string | null
  // The calldata with the minimum the leg must receive.
  readonly data: (minimum: bigint) => Hex
}

type TradeTarget = Readonly<{
  token: string
  leg: string
  amountIn: bigint
  nowMs: number
  pay: EvmPayAsset
}>

// What a leg pays into PancakeSwap and is paid out of it: WBNB, whose router wraps and unwraps
// BNB, or bnbZEC.
function pancakePaySide(venue: TokenVenue): string {
  return venue.quote === 'zec' ? FOUR_MEME_BSC.zec : FOUR_MEME_BSC.wbnb
}

function pancakeBuyPath(venue: TokenVenue, token: string): Hex[] {
  const through = venue.quote === 'usdt' ? [FOUR_MEME_BSC.usdt] : []
  return [pancakePaySide(venue), ...through, token] as Hex[]
}

function pancakeSalePath(venue: TokenVenue, token: string): Hex[] {
  return [...pancakeBuyPath(venue, token)].reverse()
}

function flapSwapData(input: string, output: string, amountIn: bigint, minimum: bigint): Hex {
  return encodeFunctionData({
    abi,
    functionName: 'swapExactInput',
    args: [
      {
        inputToken: input as Hex,
        outputToken: output as Hex,
        inputAmount: amountIn,
        minOutputAmount: minimum,
        permitData: '0x'
      }
    ]
  })
}

// What a Flap token's Portal trade pays with or pays out: the zero address for BNB, else bnbZEC.
function flapPayToken(venue: TokenVenue): string {
  return venue.quote === 'zec' ? FOUR_MEME_BSC.zec : ZERO_ADDRESS
}

function gachaBuyData(token: string, funds: bigint, minimum: bigint): Hex {
  return `${GACHA_BUY_SELECTOR}${encodeAbiParameters(gachaBuyParameters, [
    token as Hex,
    funds,
    minimum,
    0n,
    '0x'
  ]).slice(2)}`
}

async function buyCall(
  port: EvmCallPort,
  venue: TokenVenue,
  target: TradeTarget,
  block: bigint
): Promise<TradeCall> {
  const { token, leg, amountIn } = target
  if (amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to trade')
  if (venue.route === 'pancakeswap-v2' && venue.quote === 'zec') {
    const path = pancakeBuyPath(venue, token)
    const deadline = swapDeadline(target.nowMs)
    return {
      route: venue.route,
      to: FOUR_MEME_BSC.pancakeRouter,
      value: 0n,
      amountIn,
      spender: FOUR_MEME_BSC.pancakeRouter,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'swapExactTokensForTokensSupportingFeeOnTransferTokens',
          args: [amountIn, minimum, path, leg as Hex, deadline]
        })
    }
  }
  if (venue.route === 'flap') {
    const zec = venue.quote === 'zec'
    return {
      route: 'flap',
      to: FOUR_MEME_BSC.flapPortal,
      value: zec ? 0n : amountIn,
      amountIn,
      spender: zec ? FOUR_MEME_BSC.flapPortal : null,
      data: minimum => flapSwapData(flapPayToken(venue), token, amountIn, minimum)
    }
  }
  if (venue.route === 'pancakeswap-v2') {
    const path = pancakeBuyPath(venue, token)
    const deadline = swapDeadline(target.nowMs)
    return {
      route: venue.route,
      to: FOUR_MEME_BSC.pancakeRouter,
      value: amountIn,
      amountIn,
      spender: null,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'swapExactETHForTokensSupportingFeeOnTransferTokens',
          args: [minimum, path, leg as Hex, deadline]
        })
    }
  }
  if (venue.curve === '4gacha') {
    const funds =
      venue.quote === 'usdt'
        ? ((await quotePancake(
            port,
            amountIn,
            [FOUR_MEME_BSC.wbnb as Hex, FOUR_MEME_BSC.usdt as Hex],
            block
          )) *
            GACHA_USDT_FUNDS_PERCENT) /
          100n
        : amountIn
    return {
      route: 'four.meme',
      to: FOUR_MEME_BSC.gacha,
      value: amountIn,
      amountIn,
      spender: null,
      data: minimum => gachaBuyData(token, funds, minimum)
    }
  }
  if (venue.quote === 'usdt') {
    // four.meme's helper swaps the leg's BNB into USDT and buys with it in one transaction. A curve
    // near its end takes only part of a buy and refunds the rest in USDT, which the leg would then
    // have to sell back; such a buy is refused instead.
    const usdt = await quotePancake(
      port,
      amountIn,
      [FOUR_MEME_BSC.wbnb as Hex, FOUR_MEME_BSC.usdt as Hex],
      block
    )
    const room = (usdt * CURVE_ROOM_PERCENT) / 100n
    const [, , , roomCost, roomFee] = await read<readonly [string, string, bigint, bigint, bigint]>(
      port,
      FOUR_MEME_BSC.helper3,
      'tryBuy',
      [token, 0n, room],
      block
    )
    if ((roomCost + roomFee) * 10_000n < room * 9_999n) {
      throw new EvmTradeRefusedError(
        'four.meme has less left on this curve than this buy; buy less'
      )
    }
    return {
      route: 'four.meme',
      to: FOUR_MEME_BSC.helper3,
      value: amountIn,
      amountIn,
      spender: null,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'buyWithEth',
          args: [0n, token as Hex, leg as Hex, amountIn, minimum]
        })
    }
  }
  const curveAmount = (amountIn / CURVE_UNIT) * CURVE_UNIT
  if (curveAmount === 0n) throw new EvmTradeRefusedError('Amount is too small to trade')
  const [, , estimatedAmount, , , amountMsgValue, , amountFunds] = await read<
    readonly [string, string, bigint, bigint, bigint, bigint, bigint, bigint]
  >(port, FOUR_MEME_BSC.helper3, 'tryBuy', [token, 0n, curveAmount], block)
  // Launch fees are already in the quote; never pay more than asked.
  if (amountMsgValue > curveAmount || amountFunds > curveAmount || estimatedAmount === 0n) {
    throw new Error('four.meme quoted more BNB than requested for this buy')
  }
  return {
    route: 'four.meme',
    to: FOUR_MEME_BSC.tokenManager2,
    value: amountMsgValue,
    amountIn: amountMsgValue,
    spender: null,
    data: minimum =>
      encodeFunctionData({
        abi,
        functionName: 'buyTokenAMAP',
        args: [token as Hex, amountFunds, minimum]
      })
  }
}

function saleCall(venue: TokenVenue, target: TradeTarget): TradeCall {
  const { token, leg } = target
  if (target.amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to trade')
  if (venue.route === 'pancakeswap-v2' && venue.quote === 'zec') {
    const { amountIn } = target
    const path = pancakeSalePath(venue, token)
    const deadline = swapDeadline(target.nowMs)
    return {
      route: venue.route,
      to: FOUR_MEME_BSC.pancakeRouter,
      value: 0n,
      amountIn,
      spender: FOUR_MEME_BSC.pancakeRouter,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'swapExactTokensForTokensSupportingFeeOnTransferTokens',
          args: [amountIn, minimum, path, leg as Hex, deadline]
        })
    }
  }
  if (venue.route === 'flap') {
    const { amountIn } = target
    return {
      route: 'flap',
      to: FOUR_MEME_BSC.flapPortal,
      value: 0n,
      amountIn,
      spender: FOUR_MEME_BSC.flapPortal,
      data: minimum => flapSwapData(token, flapPayToken(venue), amountIn, minimum)
    }
  }
  if (venue.route === 'pancakeswap-v2') {
    const { amountIn } = target
    const path = pancakeSalePath(venue, token)
    const deadline = swapDeadline(target.nowMs)
    return {
      route: venue.route,
      to: FOUR_MEME_BSC.pancakeRouter,
      value: 0n,
      amountIn,
      spender: FOUR_MEME_BSC.pancakeRouter,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'swapExactTokensForETHSupportingFeeOnTransferTokens',
          args: [amountIn, minimum, path, leg as Hex, deadline]
        })
    }
  }
  if (venue.curve === '4gacha') {
    const { amountIn } = target
    return {
      route: 'four.meme',
      to: FOUR_MEME_BSC.gacha,
      value: 0n,
      amountIn,
      spender: FOUR_MEME_BSC.gacha,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'sell',
          args: [token as Hex, amountIn, minimum, GACHA_PAYOUT_BNB, '0x']
        })
    }
  }
  const amountIn = (target.amountIn / CURVE_UNIT) * CURVE_UNIT
  if (amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to trade')
  if (venue.quote === 'usdt') {
    return {
      route: 'four.meme',
      to: FOUR_MEME_BSC.helper3,
      value: 0n,
      amountIn,
      // The helper sells through TokenManager2, which takes the tokens from the leg.
      spender: FOUR_MEME_BSC.tokenManager2,
      data: minimum =>
        encodeFunctionData({
          abi,
          functionName: 'sellForEth',
          args: [0n, token as Hex, amountIn, minimum, 0n, ZERO_ADDRESS]
        })
    }
  }
  return {
    route: 'four.meme',
    to: FOUR_MEME_BSC.tokenManager2,
    value: 0n,
    amountIn,
    spender: FOUR_MEME_BSC.tokenManager2,
    data: minimum =>
      encodeFunctionData({
        abi,
        functionName: 'sellToken',
        args: [0n, token as Hex, amountIn, minimum]
      })
  }
}

/**
 * What a sale fetches by the route's own quote, for when the node cannot simulate it. TokenManager2
 * also checks a sale's minimum against its proceeds before its fee and the token's tax, which its
 * quote prices exactly, so that minimum always comes from the quote.
 */
async function quoteSale(
  port: EvmCallPort,
  venue: TokenVenue,
  call: TradeCall,
  token: string,
  block: bigint
): Promise<{ readonly out: bigint | null; readonly minimum?: (slippageBps: number) => bigint }> {
  if (venue.route === 'pancakeswap-v2') {
    return { out: await quotePancake(port, call.amountIn, pancakeSalePath(venue, token), block) }
  }
  if (venue.route === 'flap') {
    const out = await read<bigint>(
      port,
      FOUR_MEME_BSC.flapPortal,
      'quoteExactInput',
      [{ inputToken: token, outputToken: flapPayToken(venue), inputAmount: call.amountIn }],
      block
    )
    return { out }
  }
  // 4Gacha quotes nothing.
  if (venue.curve === '4gacha') return { out: null }
  const [, , funds, fee] = await read<readonly [string, string, bigint, bigint]>(
    port,
    FOUR_MEME_BSC.helper3,
    'trySell',
    [token, call.amountIn],
    block
  )
  if (funds === 0n) {
    throw new EvmTradeRefusedError('This sale is too small to cover the four.meme fee')
  }
  if (venue.quote === 'usdt') {
    return {
      out: await quotePancake(
        port,
        funds,
        [FOUR_MEME_BSC.usdt as Hex, FOUR_MEME_BSC.wbnb as Hex],
        block
      )
    }
  }
  return { out: funds, minimum: slippageBps => withSlippage(funds + fee, slippageBps) }
}

// ---- Planning ------------------------------------------------------------------------------------

function balanceCall(token: string, owner: string): EvmCallPlan {
  return {
    to: token,
    value: '0',
    data: encodeFunctionData({ abi, functionName: 'balanceOf', args: [owner as Hex] })
  }
}

function approveCall(token: string, spender: string): EvmCallPlan {
  return {
    to: token,
    value: '0',
    data: encodeFunctionData({ abi, functionName: 'approve', args: [spender as Hex, MAX_UINT256] })
  }
}

function plannedCall(call: TradeCall, minimum: bigint): EvmCallPlan {
  return { to: call.to, value: call.value.toString(), data: call.data(minimum) }
}

function readUint(result: EvmSimulatedCall | undefined): bigint {
  if (!result?.success || !/^0x[0-9a-fA-F]{64}$/.test(result.returnData)) {
    throw new Error('Could not read the task address balance')
  }
  return BigInt(result.returnData)
}

function percent(part: bigint, whole: bigint): string {
  return (Number((part * 1_000n) / whole) / 10).toString()
}

// A token's venue changes only when it graduates from its curve to PancakeSwap, so the trades of
// one token on several addresses read it once. A plan that fails on a venue read for an earlier
// plan reads it again before it refuses.
export const TOKEN_VENUE_TTL_MS = 60_000

/** Where tokens trade, read once and shared by the plans made within a minute. */
export interface TokenVenueCache {
  // `reused` when the venue was already read, or being read, before this call asked for it.
  read(
    token: string,
    load: () => Promise<TokenVenue>
  ): Promise<Readonly<{ venue: TokenVenue; reused: boolean }>>
  forget(token: string): void
}

export function createTokenVenueCache(now: () => number = Date.now): TokenVenueCache {
  const entries = new Map<string, Readonly<{ venue: Promise<TokenVenue>; at: number }>>()
  return {
    async read(token, load) {
      const entry = entries.get(token)
      if (entry && now() - entry.at < TOKEN_VENUE_TTL_MS) {
        return { venue: await entry.venue, reused: true }
      }
      const created = { venue: load(), at: now() }
      entries.set(token, created)
      try {
        return { venue: await created.venue, reused: false }
      } catch (error) {
        // A failed read is not kept, so the next plan reads again.
        if (entries.get(token) === created) entries.delete(token)
        throw error
      }
    },
    forget(token) {
      entries.delete(token)
    }
  }
}

function sameVenue(a: TokenVenue, b: TokenVenue): boolean {
  return a.route === b.route && a.curve === b.curve && a.quote === b.quote
}

export async function planEvmTrade(
  port: EvmCallPort,
  input: EvmTradeInput,
  venues?: TokenVenueCache
): Promise<EvmTradePlan> {
  const target: TradeTarget = {
    token: normalizeEvmToken(input.token),
    leg: input.leg.toLowerCase(),
    amountIn: BigInt(input.amountIn),
    nowMs: input.nowMs,
    pay: input.pay ?? 'bnb'
  }
  const load = () => readTokenVenue(port, target.token)
  // Every read and simulation of one plan sees the same block, so they agree with each other. A
  // public node's backends can lag one another by a block or two, so it is a little behind. The
  // venue is read at the head alongside; one that changed in between fails the simulation.
  const [head, known] = await Promise.all([
    port.blockNumber(),
    venues ? venues.read(target.token, load) : load().then(venue => ({ venue, reused: false }))
  ])
  const block = head - PINNED_BLOCK_LAG
  const plan = (venue: TokenVenue) => {
    if (input.side === 'buy') {
      assertPays(venue, target.pay)
      return planBuy(port, venue, target, input.slippageBps, block)
    }
    // A sale is paid in what the token is priced in, whatever the task pays with: a ZEC task's
    // return then swaps the bnbZEC back to BNB.
    const pay: EvmPayAsset = venue.quote === 'zec' ? 'zec' : 'bnb'
    return planSale(port, venue, { ...target, pay }, input.slippageBps, block)
  }
  try {
    return await plan(known.venue)
  } catch (error) {
    if (!venues || !known.reused) throw error
    // The venue was read for an earlier plan, and a token that graduated since trades elsewhere.
    venues.forget(target.token)
    const fresh = await venues.read(target.token, load).catch(() => null)
    if (!fresh || sameVenue(fresh.venue, known.venue)) throw error
    return plan(fresh.venue)
  }
}

/**
 * Brackets calls with balance reads of the leg's tokens, so a simulation shows what they moved. A
 * ZEC task's leg is paid in bnbZEC, which the reads include; a BNB task's leg is paid in BNB, which
 * each call reports itself.
 */
function bracketed(
  leg: string,
  assets: readonly string[],
  calls: readonly EvmCallPlan[]
): Readonly<{
  calls: readonly EvmCallPlan[]
  read: (results: readonly EvmSimulatedCall[]) => Readonly<{
    moved: readonly EvmSimulatedCall[]
    change: (asset: string) => bigint
  }>
}> {
  const reads = assets.map(asset => balanceCall(asset, leg))
  return {
    calls: [...reads, ...calls, ...reads],
    read: results => {
      const before = results.slice(0, reads.length)
      const moved = results.slice(reads.length, reads.length + calls.length)
      const after = results.slice(reads.length + calls.length)
      return {
        moved,
        change: asset => {
          const index = assets.indexOf(asset)
          return readUint(after[index]) - readUint(before[index])
        }
      }
    }
  }
}

async function planBuy(
  port: EvmCallPort,
  venue: TokenVenue,
  target: TradeTarget,
  slippageBps: number,
  block: bigint
): Promise<EvmTradePlan> {
  const { token, leg } = target
  const zec = target.pay === 'zec'
  const call = await buyCall(port, venue, target, block)
  const buy = plannedCall(call, 0n)
  // A ZEC buy needs the venue let take the leg's bnbZEC, read at the head alongside.
  const allowing = call.spender
    ? readEvmTokenAllowance(port, FOUR_MEME_BSC.zec, leg, call.spender)
    : null
  allowing?.catch(() => {})
  // The simulation approves first, as the leg will have by the time the buy is sent.
  const approved = call.spender ? [approveCall(FOUR_MEME_BSC.zec, call.spender)] : []
  // Without the node's simulation nothing bounds what a buy gets, so the wallet does not buy.
  const simulate = (blocks: readonly (readonly EvmCallPlan[])[]) =>
    port.simulate({ from: leg, block, blocks }).catch((error: unknown) => {
      if (error instanceof EvmSimulationUnavailableError) {
        throw new EvmTradeRefusedError('The BSC node could not check this buy; try again later')
      }
      throw error
    })
  // The buy alone: what reaches the leg after the token's own tax, what it paid, and whether a
  // curve near its end would refund part of it in USDT.
  const measured = [token, FOUR_MEME_BSC.usdt, ...(zec ? [FOUR_MEME_BSC.zec] : [])]
  const alone = bracketed(leg, measured, [buy])
  const [results = []] = await simulate([[...approved, ...alone.calls]])
  const { moved, change } = alone.read(results.slice(approved.length))
  const bought = moved[0]
  if (!bought?.success) throw new EvmTradeRefusedError('The trade would fail on chain')
  const received = change(token)
  if (received <= 0n) throw new EvmTradeRefusedError('This buy would get no tokens')
  if (change(FOUR_MEME_BSC.usdt) >= EVM_USDT_RESIDUE_MIN) {
    throw new EvmTradeRefusedError('four.meme has less left on this curve than this buy; buy less')
  }
  const spent = zec ? -change(FOUR_MEME_BSC.zec) : call.value - bought.nativeIn
  const minimum = withSlippage(received, slippageBps)
  const planned = plannedCall(call, minimum)
  // The exact call is known now, so its estimate runs while the sale back is checked. A ZEC buy
  // the leg has not yet approved would revert at the head, so its estimate waits for the approval.
  const allowance = allowing ? await allowing : null
  const estimating =
    allowance === null || allowance >= call.amountIn
      ? estimateEvmGasLimit(port, leg, planned)
      : null
  estimating?.catch(() => {})
  // Then everything straight back, a block later: the token must sell, and a round trip must not
  // cost more than fees and a modest tax.
  const sale = saleCall(venue, { ...target, amountIn: received })
  const back = bracketed(leg, zec ? [FOUR_MEME_BSC.zec] : [], [
    approveCall(token, sale.spender!),
    plannedCall(sale, 0n)
  ])
  const [, backResults = []] = await simulate([[...approved, buy], back.calls])
  const {
    moved: [approval, sold],
    change: backChange
  } = back.read(backResults)
  if (!approval?.success || !sold?.success) {
    throw new EvmTradeRefusedError(
      'Selling this token right after buying it fails on chain, so the wallet does not buy it'
    )
  }
  const returned = zec ? backChange(FOUR_MEME_BSC.zec) : sold.nativeIn
  if (returned * 100n < spent * MIN_ROUND_TRIP_PERCENT) {
    throw new EvmTradeRefusedError(
      `Selling right after this buy would bring back only ${percent(returned, spent)}% of the ${zec ? 'ZEC' : 'BNB'}, so the wallet does not buy it`
    )
  }
  // A ZEC task's leg also swaps its bnbZEC back to BNB before it returns.
  const saleGas = approval.gasUsed + sold.gasUsed + (zec ? ZEC_RETURN_GAS : 0n)
  return Object.freeze({
    route: call.route,
    side: 'buy',
    token,
    amountIn: call.amountIn.toString(),
    outAmount: received.toString(),
    minAmountOut: minimum.toString(),
    spender: call.spender,
    ...(allowance === null ? {} : { allowance: allowance.toString() }),
    saleGas: saleGas.toString(),
    gasUsed: bought.gasUsed.toString(),
    ...(estimating ? { gasLimit: (await estimating).toString() } : {}),
    ...planned
  })
}

async function planSale(
  port: EvmCallPort,
  venue: TokenVenue,
  target: TradeTarget,
  slippageBps: number,
  block: bigint
): Promise<EvmTradePlan> {
  const { token, leg } = target
  const zec = target.pay === 'zec'
  const call = saleCall(venue, target)
  const tokenManagerSale =
    venue.route === 'four.meme' && venue.curve === 'token-manager-2' && venue.quote === 'bnb'
  // TokenManager2 checks a curve sale against its own quote, so that one is read alongside.
  const quoting = tokenManagerSale ? quoteSale(port, venue, call, token, block) : null
  quoting?.catch(() => {})
  const allowing = readEvmTokenAllowance(port, token, leg, call.spender!)
  allowing.catch(() => {})
  let received: bigint | null = null
  let gasUsed: bigint | null = null
  try {
    // Approved first, as the leg will be by the time the sale itself is sent.
    const sale = bracketed(leg, zec ? [FOUR_MEME_BSC.zec] : [], [plannedCall(call, 0n)])
    const [results = []] = await port.simulate({
      from: leg,
      block,
      blocks: [[approveCall(token, call.spender!), ...sale.calls]]
    })
    const { moved, change } = sale.read(results.slice(1))
    const sold = moved[0]
    if (!sold?.success) throw new EvmTradeRefusedError('The trade would fail on chain')
    received = zec ? change(FOUR_MEME_BSC.zec) : sold.nativeIn
    gasUsed = sold.gasUsed
  } catch (error) {
    // A return must not stall on the node: the route's own quote prices the sale instead.
    if (!(error instanceof EvmSimulationUnavailableError)) throw error
  }
  const quoted =
    quoting !== null
      ? await quoting
      : received === null
        ? await quoteSale(port, venue, call, token, block)
        : null
  const outAmount = received ?? quoted?.out ?? null
  if (outAmount === null) {
    throw new EvmTradeRefusedError('The BSC node could not check this sale; try again later')
  }
  if (outAmount === 0n) {
    throw new EvmTradeRefusedError(`This sale would bring back no ${zec ? 'ZEC' : 'BNB'}`)
  }
  const minimum = quoted?.minimum?.(slippageBps) ?? withSlippage(outAmount, slippageBps)
  return Object.freeze({
    route: call.route,
    side: 'sell',
    token,
    amountIn: call.amountIn.toString(),
    outAmount: outAmount.toString(),
    minAmountOut: withSlippage(outAmount, slippageBps).toString(),
    spender: call.spender,
    allowance: (await allowing).toString(),
    ...(gasUsed === null ? {} : { gasUsed: gasUsed.toString() }),
    ...plannedCall(call, minimum)
  })
}

// ---- BNB and bnbZEC ------------------------------------------------------------------------------

type ZecSwapInput = Readonly<{ leg: string; amountIn: string; slippageBps: number; nowMs: number }>

async function quoteZecPool(port: EvmCallPort, from: string, to: string, amountIn: bigint) {
  let out: bigint
  try {
    ;[out] = await read<readonly [bigint, bigint, number, bigint]>(
      port,
      FOUR_MEME_BSC.pancakeV3Quoter,
      'quoteExactInputSingle',
      [{ tokenIn: from, tokenOut: to, amountIn, fee: ZEC_POOL_FEE, sqrtPriceLimitX96: 0n }]
    )
  } catch {
    throw new EvmTradeRefusedError('PancakeSwap could not price this swap between BNB and ZEC')
  }
  if (out === 0n) throw new EvmTradeRefusedError('Amount is too small to swap')
  return out
}

function zecPoolSwap(
  from: string,
  to: string,
  recipient: string,
  amountIn: bigint,
  minimum: bigint,
  nowMs: number
): Hex {
  return encodeFunctionData({
    abi,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: from as Hex,
        tokenOut: to as Hex,
        fee: ZEC_POOL_FEE,
        recipient: recipient as Hex,
        deadline: swapDeadline(nowMs),
        amountIn,
        amountOutMinimum: minimum,
        sqrtPriceLimitX96: 0n
      }
    ]
  })
}

/** Swaps a ZEC task leg's BNB into bnbZEC on PancakeSwap V3, once its funding has arrived. */
export async function planEvmZecPurchase(
  port: EvmCallPort,
  input: ZecSwapInput
): Promise<EvmTradePlan> {
  const amountIn = BigInt(input.amountIn)
  if (amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to swap')
  const leg = input.leg.toLowerCase()
  const { wbnb, zec } = FOUR_MEME_BSC
  const outAmount = await quoteZecPool(port, wbnb, zec, amountIn)
  const minAmountOut = withSlippage(outAmount, input.slippageBps)
  return Object.freeze({
    route: 'pancakeswap-v3',
    side: 'buy',
    token: zec,
    amountIn: amountIn.toString(),
    outAmount: outAmount.toString(),
    minAmountOut: minAmountOut.toString(),
    spender: null,
    to: FOUR_MEME_BSC.pancakeV3Router,
    value: amountIn.toString(),
    data: zecPoolSwap(wbnb, zec, leg, amountIn, minAmountOut, input.nowMs)
  })
}

/**
 * Swaps a ZEC task leg's bnbZEC back into BNB on PancakeSwap V3, for its return: the router keeps
 * the WBNB it swaps to and unwraps it to the leg in the same transaction.
 */
export async function planEvmZecSale(
  port: EvmCallPort,
  input: ZecSwapInput
): Promise<EvmTradePlan> {
  const amountIn = BigInt(input.amountIn)
  if (amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to swap')
  const leg = input.leg.toLowerCase()
  const { wbnb, zec, pancakeV3Router } = FOUR_MEME_BSC
  const [outAmount, allowance] = await Promise.all([
    quoteZecPool(port, zec, wbnb, amountIn),
    readEvmTokenAllowance(port, zec, leg, pancakeV3Router)
  ])
  const minAmountOut = withSlippage(outAmount, input.slippageBps)
  const unwrap = encodeFunctionData({
    abi,
    functionName: 'unwrapWETH9',
    args: [minAmountOut, leg as Hex]
  })
  return Object.freeze({
    route: 'pancakeswap-v3',
    side: 'sell',
    token: zec,
    amountIn: amountIn.toString(),
    outAmount: outAmount.toString(),
    minAmountOut: minAmountOut.toString(),
    spender: pancakeV3Router,
    allowance: allowance.toString(),
    to: pancakeV3Router,
    value: '0',
    data: encodeFunctionData({
      abi,
      functionName: 'multicall',
      args: [[zecPoolSwap(zec, wbnb, pancakeV3Router, amountIn, minAmountOut, input.nowMs), unwrap]]
    })
  })
}

/** Sells USDT four.meme refunded to a leg back into BNB on PancakeSwap V2, for the return. */
export async function planEvmUsdtSale(
  port: EvmCallPort,
  input: Readonly<{ leg: string; amountIn: string; slippageBps: number; nowMs: number }>
): Promise<EvmTradePlan> {
  const amountIn = BigInt(input.amountIn)
  if (amountIn === 0n) throw new EvmTradeRefusedError('Amount is too small to trade')
  const path = [FOUR_MEME_BSC.usdt as Hex, FOUR_MEME_BSC.wbnb as Hex]
  const leg = input.leg.toLowerCase()
  const [outAmount, allowance] = await Promise.all([
    quotePancake(port, amountIn, path),
    readEvmTokenAllowance(port, FOUR_MEME_BSC.usdt, leg, FOUR_MEME_BSC.pancakeRouter)
  ])
  const minAmountOut = withSlippage(outAmount, input.slippageBps)
  return Object.freeze({
    route: 'pancakeswap-v2',
    side: 'sell',
    token: FOUR_MEME_BSC.usdt,
    amountIn: amountIn.toString(),
    outAmount: outAmount.toString(),
    minAmountOut: minAmountOut.toString(),
    spender: FOUR_MEME_BSC.pancakeRouter,
    allowance: allowance.toString(),
    to: FOUR_MEME_BSC.pancakeRouter,
    value: '0',
    data: encodeFunctionData({
      abi,
      functionName: 'swapExactTokensForETHSupportingFeeOnTransferTokens',
      args: [amountIn, minAmountOut, path, leg as Hex, swapDeadline(input.nowMs)]
    })
  })
}

// The contracts a leg may let take a token it bought, and those it may let take its bnbZEC.
const TOKEN_SPENDERS: readonly string[] = [
  FOUR_MEME_BSC.tokenManager2,
  FOUR_MEME_BSC.gacha,
  FOUR_MEME_BSC.pancakeRouter,
  FOUR_MEME_BSC.flapPortal
]
/**
 * What a ZEC task's leg approves for its bnbZEC once it has swapped into it, before it trades: the
 * venues it buys on, and the pool it swaps back to BNB in on its return.
 */
export const EVM_ZEC_SPENDERS: readonly string[] = Object.freeze([
  FOUR_MEME_BSC.flapPortal,
  FOUR_MEME_BSC.pancakeRouter,
  FOUR_MEME_BSC.pancakeV3Router
])

/**
 * A task leg is a one-time wallet holding only this task's tokens, so it lets the trading
 * contracts the wallet itself chose take any amount; each later sale then needs one transaction.
 * USDT only ever goes to PancakeSwap V2, to be sold back into BNB. bnbZEC goes to Flap and
 * PancakeSwap V2 to buy, and to PancakeSwap V3 to be swapped back into BNB.
 */
export function planEvmApprove(token: string, spender: string): EvmCallPlan {
  const normalizedSpender = spender.toLowerCase()
  const normalizedToken = token.toLowerCase()
  const allowed =
    normalizedToken === FOUR_MEME_BSC.usdt
      ? normalizedSpender === FOUR_MEME_BSC.pancakeRouter
      : normalizedToken === FOUR_MEME_BSC.zec
        ? EVM_ZEC_SPENDERS.includes(normalizedSpender)
        : TOKEN_SPENDERS.includes(normalizedSpender)
  if (!allowed) throw new Error('Task legs only approve the trading contracts the wallet uses')
  const paid = normalizedToken === FOUR_MEME_BSC.usdt || normalizedToken === FOUR_MEME_BSC.zec
  return Object.freeze({
    to: paid ? normalizedToken : normalizeEvmToken(token),
    value: '0',
    data: encodeFunctionData({
      abi,
      functionName: 'approve',
      args: [normalizedSpender as Hex, MAX_UINT256]
    })
  })
}

// ---- The last check before signing ------------------------------------------------------------

type DecodedCall = Readonly<{ functionName: string; args: readonly unknown[] }>

function decodeCall(data: string): DecodedCall | null {
  try {
    if (data.toLowerCase().startsWith(GACHA_BUY_SELECTOR)) {
      const args = decodeAbiParameters(gachaBuyParameters, hex(`0x${data.slice(10)}`))
      return { functionName: 'gachaBuy', args }
    }
    const decoded = decodeFunctionData({ abi, data: hex(data) })
    return { functionName: decoded.functionName, args: decoded.args ?? [] }
  } catch {
    return null
  }
}

function sameAddress(value: unknown, address: string): boolean {
  return typeof value === 'string' && value.toLowerCase() === address
}

function isTradedToken(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    normalizeEvmToken(value)
    return true
  } catch {
    return false
  }
}

function addressList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return null
  return value.map(item => (item as string).toLowerCase())
}

// The PancakeSwap paths the wallet builds: BNB to a token, directly or through USDT.
function isBuyPath(path: readonly string[] | null): boolean {
  if (!path || path[0] !== FOUR_MEME_BSC.wbnb) return false
  if (path.length === 2) return isTradedToken(path[1])
  return path.length === 3 && path[1] === FOUR_MEME_BSC.usdt && isTradedToken(path[2])
}

// A token back to BNB, directly or through USDT, or USDT itself back to BNB.
function isSellPath(path: readonly string[] | null): boolean {
  if (!path || path.at(-1) !== FOUR_MEME_BSC.wbnb) return false
  if (path.length === 2) return isTradedToken(path[0]) || path[0] === FOUR_MEME_BSC.usdt
  return path.length === 3 && isTradedToken(path[0]) && path[1] === FOUR_MEME_BSC.usdt
}

// bnbZEC to a token, or a token to bnbZEC.
function isZecPath(path: readonly string[] | null): boolean {
  if (!path || path.length !== 2) return false
  const [from, to] = path
  return (
    (from === FOUR_MEME_BSC.zec && isTradedToken(to)) ||
    (isTradedToken(from) && to === FOUR_MEME_BSC.zec)
  )
}

type FlapSwap = Readonly<{
  inputToken: string
  outputToken: string
  inputAmount: bigint
  permitData: string
}>

// A Flap trade between a token and BNB or bnbZEC; only a BNB buy carries BNB, exactly its input.
function isFlapSwap(value: bigint, swap: FlapSwap | undefined): boolean {
  if (!swap || swap.permitData !== '0x') return false
  const input = swap.inputToken.toLowerCase()
  const output = swap.outputToken.toLowerCase()
  const pays = (address: string) => address === ZERO_ADDRESS || address === FOUR_MEME_BSC.zec
  if (pays(input) && isTradedToken(output)) {
    return input === ZERO_ADDRESS ? value > 0n && value === swap.inputAmount : value === 0n
  }
  return isTradedToken(input) && pays(output) && value === 0n
}

type PoolSwap = Readonly<{
  tokenIn: string
  tokenOut: string
  fee: number
  recipient: string
  amountIn: bigint
  amountOutMinimum: bigint
  sqrtPriceLimitX96: bigint
}>

function isZecPoolSwap(swap: PoolSwap | undefined, from: string, to: string, recipient: string) {
  return (
    swap !== undefined &&
    sameAddress(swap.tokenIn, from) &&
    sameAddress(swap.tokenOut, to) &&
    swap.fee === ZEC_POOL_FEE &&
    sameAddress(swap.recipient, recipient) &&
    swap.sqrtPriceLimitX96 === 0n
  )
}

// BNB into bnbZEC for the leg, or bnbZEC into WBNB the router then unwraps to the leg.
function isZecPoolCall(value: bigint, leg: string, call: DecodedCall): boolean {
  const { wbnb, zec, pancakeV3Router } = FOUR_MEME_BSC
  if (call.functionName === 'exactInputSingle') {
    const [swap] = call.args as [PoolSwap | undefined]
    return isZecPoolSwap(swap, wbnb, zec, leg) && value > 0n && value === swap!.amountIn
  }
  if (call.functionName !== 'multicall' || value !== 0n) return false
  const [inner] = call.args as [unknown]
  if (!Array.isArray(inner) || inner.length !== 2) return false
  const [swapCall, unwrapCall] = inner.map(item =>
    typeof item === 'string' ? decodeCall(item) : null
  )
  if (swapCall?.functionName !== 'exactInputSingle') return false
  if (unwrapCall?.functionName !== 'unwrapWETH9') return false
  const [swap] = swapCall.args as [PoolSwap | undefined]
  const [, recipient] = unwrapCall.args
  return isZecPoolSwap(swap, zec, wbnb, pancakeV3Router) && sameAddress(recipient, leg)
}

function isPlannedCall(to: string, value: bigint, leg: string, call: DecodedCall): boolean {
  const { functionName, args } = call
  if (to === FOUR_MEME_BSC.tokenManager2) {
    if (functionName === 'buyTokenAMAP') {
      const [token, funds] = args
      return isTradedToken(token) && value > 0n && typeof funds === 'bigint' && funds <= value
    }
    if (functionName === 'sellToken') {
      const [origin, token] = args
      return origin === 0n && isTradedToken(token) && value === 0n
    }
    return false
  }
  if (to === FOUR_MEME_BSC.helper3) {
    if (functionName === 'buyWithEth') {
      const [origin, token, recipient, funds] = args
      return (
        origin === 0n &&
        isTradedToken(token) &&
        sameAddress(recipient, leg) &&
        value > 0n &&
        funds === value
      )
    }
    if (functionName === 'sellForEth') {
      const [origin, token, , , feeRate, feeRecipient] = args
      return (
        origin === 0n &&
        isTradedToken(token) &&
        feeRate === 0n &&
        sameAddress(feeRecipient, ZERO_ADDRESS) &&
        value === 0n
      )
    }
    return false
  }
  if (to === FOUR_MEME_BSC.gacha) {
    // 4Gacha trades for its caller: tokens and proceeds go to the leg. A signed request in the
    // trailing bytes could make it do something else, so those stay empty.
    if (functionName === 'gachaBuy') {
      const [token, , , option, extra] = args
      return isTradedToken(token) && value > 0n && option === 0n && extra === '0x'
    }
    if (functionName === 'sell') {
      const [token, , , payout, extra] = args
      return isTradedToken(token) && value === 0n && payout === GACHA_PAYOUT_BNB && extra === '0x'
    }
    return false
  }
  // Flap's Portal trades for its caller too, and a permit could spend more than the call names.
  if (to === FOUR_MEME_BSC.flapPortal) {
    return functionName === 'swapExactInput' && isFlapSwap(value, args[0] as FlapSwap)
  }
  if (to === FOUR_MEME_BSC.pancakeV3Router) return isZecPoolCall(value, leg, call)
  if (to === FOUR_MEME_BSC.pancakeRouter) {
    if (functionName === 'swapExactETHForTokensSupportingFeeOnTransferTokens') {
      const [, path, recipient] = args
      return value > 0n && sameAddress(recipient, leg) && isBuyPath(addressList(path))
    }
    if (functionName === 'swapExactTokensForETHSupportingFeeOnTransferTokens') {
      const [, , path, recipient] = args
      return value === 0n && sameAddress(recipient, leg) && isSellPath(addressList(path))
    }
    if (functionName === 'swapExactTokensForTokensSupportingFeeOnTransferTokens') {
      const [, , path, recipient] = args
      return value === 0n && sameAddress(recipient, leg) && isZecPath(addressList(path))
    }
    return false
  }
  if (functionName !== 'approve' || value !== 0n) return false
  const [spender] = args
  if (typeof spender !== 'string') return false
  const normalizedSpender = spender.toLowerCase()
  if (to === FOUR_MEME_BSC.usdt) return normalizedSpender === FOUR_MEME_BSC.pancakeRouter
  if (to === FOUR_MEME_BSC.zec) return EVM_ZEC_SPENDERS.includes(normalizedSpender)
  return isTradedToken(to) && TOKEN_SPENDERS.includes(normalizedSpender)
}

/**
 * The last check before a leg key signs a contract call, whoever planned it: the calldata must
 * decode to one of the calls this module builds. What a trade buys or returns goes only to the leg
 * itself, no third party takes a fee, a buy spends no more than the BNB it carries, and a leg
 * approves only the trading contracts the wallet uses: four.meme's TokenManager2 and 4Gacha, Flap's
 * Portal and PancakeSwap's routers, USDT only for PancakeSwap V2 and bnbZEC only for Flap and
 * PancakeSwap.
 */
export function assertEvmTaskCall(call: EvmCallPlan, legAddress: string): void {
  const decoded = decodeCall(call.data)
  if (
    !decoded ||
    !/^[0-9]{1,78}$/.test(call.value) ||
    !isPlannedCall(call.to.toLowerCase(), BigInt(call.value), legAddress.toLowerCase(), decoded)
  ) {
    throw new Error('Task addresses only sign the trades and approvals the wallet plans')
  }
}

// ---- Reads ------------------------------------------------------------------------------------

export async function readEvmTokenBalance(
  port: EvmCallPort,
  token: string,
  owner: string
): Promise<bigint> {
  return read<bigint>(port, token, 'balanceOf', [owner])
}

export async function readEvmTokenAllowance(
  port: EvmCallPort,
  token: string,
  owner: string,
  spender: string
): Promise<bigint> {
  return read<bigint>(port, token, 'allowance', [owner, spender])
}

export async function readEvmTokenDecimals(port: EvmCallPort, token: string): Promise<number> {
  const decimals = Number(await read<number | bigint>(port, token, 'decimals', []))
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error('Token decimals are invalid')
  }
  return decimals
}

/**
 * Simulates the exact call from the leg; a revert stops the trade before anything is signed. The
 * refusal is in the wallet's words: a revert reason is the token contract's text, and the page sees
 * this message.
 */
export async function estimateEvmGasLimit(
  port: EvmCallPort,
  from: string,
  plan: EvmCallPlan
): Promise<bigint> {
  let estimate: bigint
  try {
    estimate = BigInt(await port.estimateGas({ from, ...plan }))
  } catch (error) {
    throw new EvmTradeRefusedError(
      error instanceof EvmSimulationUnavailableError
        ? 'The BSC node could not check this trade; try again later'
        : 'The trade would fail on chain'
    )
  }
  if (estimate <= 0n || estimate > 3_000_000n) throw new Error('Gas estimate is invalid')
  return (estimate * GAS_HEADROOM_PERCENT) / 100n
}
