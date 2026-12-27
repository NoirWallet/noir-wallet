import { isRecord } from '@/lib/record'

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)
}

function isSolanaAddress(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
}

function isEvmAddress(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)
}

interface TaskRequest {
  readonly taskSequence: number
  readonly scene: string
  readonly legs: readonly {
    readonly legIndex: number
    readonly address: string
    readonly amountRaw?: unknown
  }[]
}

export function readTaskRequest(data: unknown, chain?: 'bsc' | 'solana'): TaskRequest | null {
  if (
    !isRecord(data) ||
    !Number.isSafeInteger(data.taskSequence) ||
    typeof data.scene !== 'string' ||
    !Array.isArray(data.legs) ||
    data.legs.length === 0
  )
    return null
  const isAddress =
    chain === 'bsc'
      ? isEvmAddress
      : chain === 'solana'
        ? isSolanaAddress
        : (value: unknown) => isEvmAddress(value) || isSolanaAddress(value)
  if (
    !data.legs.every(
      leg => isRecord(leg) && Number.isSafeInteger(leg.legIndex) && isAddress(leg.address)
    )
  )
    return null
  return { taskSequence: data.taskSequence as number, scene: data.scene, legs: data.legs }
}

// The background builds this data from a validated policy; anything malformed blocks approval.
export function readTaskAuthorizationView(data: unknown) {
  if (!isRecord(data)) return null
  const { chain, destinations, tokenCaps } = data
  if (chain !== 'bsc' && chain !== 'solana') return null
  const task = readTaskRequest(data, chain)
  const isAddress = chain === 'bsc' ? isEvmAddress : isSolanaAddress
  if (
    !task ||
    typeof data.chainName !== 'string' ||
    !Array.isArray(destinations) ||
    !destinations.every(isAddress) ||
    !isDecimal(data.lamportsCap) ||
    !Array.isArray(tokenCaps) ||
    !tokenCaps.every(cap => isRecord(cap) && isAddress(cap.mint) && isDecimal(cap.amountRaw)) ||
    !isDecimal(data.maxPriorityFeeLamports) ||
    !Number.isSafeInteger(data.durationMs) ||
    (data.durationMs as number) <= 0 ||
    (data.pay !== undefined && (chain !== 'bsc' || data.pay !== 'zec'))
  ) {
    return null
  }
  return {
    ...task,
    chain,
    pay: chain === 'bsc' ? (data.pay === 'zec' ? 'ZEC' : 'BNB') : null,
    chainName: data.chainName,
    destinations,
    lamportsCap: data.lamportsCap,
    tokenCaps: tokenCaps as readonly { readonly mint: string; readonly amountRaw: string }[],
    maxPriorityFeeLamports: data.maxPriorityFeeLamports,
    durationMs: data.durationMs as number
  } as const
}

export type TaskAuthorizationView = NonNullable<ReturnType<typeof readTaskAuthorizationView>>

// Task addresses of one task all live on one chain; EVM ones are BSC here.
export function taskAddressChain(view: TaskFundingView): 'BSC' | 'Solana' {
  return view.legs.some(leg => leg.address.startsWith('0x')) ? 'BSC' : 'Solana'
}

function isAuthorization(value: unknown): value is {
  readonly tokens: readonly string[]
  readonly weiCap: string
  readonly durationMs: number
} {
  return (
    isRecord(value) &&
    Array.isArray(value.tokens) &&
    value.tokens.length > 0 &&
    value.tokens.every(token => typeof token === 'string' && /^0x[0-9a-f]{40}$/.test(token)) &&
    isDecimal(value.weiCap) &&
    Number.isSafeInteger(value.durationMs) &&
    (value.durationMs as number) > 0
  )
}

function readZcash(value: unknown) {
  if (
    !isRecord(value) ||
    !isDecimal(value.feeRaw) ||
    !isDecimal(value.expectedOutputRaw) ||
    !isDecimal(value.minimumOutputRaw) ||
    BigInt(value.minimumOutputRaw) > BigInt(value.expectedOutputRaw) ||
    typeof value.outputSymbol !== 'string' ||
    !Number.isSafeInteger(value.outputDecimals) ||
    (value.outputDecimals as number) < 0 ||
    (value.outputDecimals as number) > 18 ||
    (value.topUp !== undefined && value.topUp !== true)
  ) {
    return null
  }
  return {
    // The Zcash network fee, in zatoshi.
    feeRaw: value.feeRaw,
    expectedOutputRaw: value.expectedOutputRaw,
    minimumOutputRaw: value.minimumOutputRaw,
    outputSymbol: value.outputSymbol,
    outputDecimals: value.outputDecimals as number,
    // More funding for an address that already trades.
    topUp: value.topUp === true
  }
}

// The background builds this from a reviewed loop; anything malformed blocks approval.
export function readTaskFundingView(data: unknown) {
  if (!isRecord(data)) return null
  const task = readTaskRequest(data)
  if (!task) return null
  const phase = data.phase
  const zcash = data.zcash === undefined ? null : readZcash(data.zcash)
  if (
    (phase !== 'fund' && phase !== 'return' && phase !== 'withdraw') ||
    (data.zcash !== undefined &&
      (zcash === null || phase !== 'fund' || data.symbol !== 'ZEC' || data.source !== undefined)) ||
    (phase === 'withdraw' && (data.resume !== undefined || data.recovered !== undefined)) ||
    typeof data.chainName !== 'string' ||
    typeof data.symbol !== 'string' ||
    !Number.isSafeInteger(data.decimals) ||
    (data.decimals as number) < 0 ||
    (data.decimals as number) > 18 ||
    (phase === 'fund' && !isDecimal(data.totalRaw)) ||
    (data.pay !== undefined && (phase === 'return' || data.pay !== 'zec')) ||
    (data.source !== undefined && (data.source !== 'zec' || data.symbol !== 'ZEC')) ||
    (data.spreadMs !== undefined && !Number.isSafeInteger(data.spreadMs)) ||
    (data.pauseAfterMs !== undefined && !Number.isSafeInteger(data.pauseAfterMs)) ||
    (data.approveBy !== undefined && !Number.isSafeInteger(data.approveBy)) ||
    (data.sellTokens !== undefined &&
      (phase !== 'return' ||
        !Array.isArray(data.sellTokens) ||
        !data.sellTokens.every(
          token => typeof token === 'string' && /^0x[0-9a-f]{40}$/.test(token)
        ))) ||
    (data.authorization !== undefined &&
      (phase !== 'fund' || data.resume === true || !isAuthorization(data.authorization))) ||
    (phase === 'fund' && !task.legs.every(leg => isDecimal(leg.amountRaw)))
  ) {
    return null
  }
  return {
    ...task,
    // Withdraw sends a task's trading coin to Shield and leaves its addresses trading.
    phase,
    // Funding a paused task again: only what is still to leave Shield.
    resume: phase === 'fund' && data.resume === true,
    chainName: data.chainName,
    symbol: data.symbol,
    decimals: data.decimals as number,
    // Funding a BSC task that trades in bnbZEC.
    zec: data.pay === 'zec',
    // A BSC task Shield funds from its ZEC: amounts are ZEC, and the return comes back as ZEC.
    fromZec: data.source === 'zec',
    totalRaw: phase === 'fund' ? (data.totalRaw as string) : null,
    spreadMs: (data.spreadMs as number | undefined) ?? 0,
    // How late a step may run before the task pauses, so that continuing it asks again.
    pauseAfterMs: (data.pauseAfterMs as number | undefined) ?? null,
    // The user can approve until then.
    approveBy: (data.approveBy as number | undefined) ?? null,
    legs: task.legs.map(leg => ({
      legIndex: leg.legIndex,
      address: leg.address,
      amountRaw: isDecimal(leg.amountRaw) ? leg.amountRaw : null
    })),
    // Returning: tokens the site named that the addresses hold, sold back first.
    sellTokens: (data.sellTokens as readonly string[] | undefined) ?? [],
    // Returning a task found on chain, whose other tokens stay on its addresses.
    recovered: phase === 'return' && data.recovered === true,
    // Funding paid from the user's Zcash account instead of Shield; amounts are then ZEC.
    zcash,
    // Funding that also lets the site trade on the task: tokens, the cap in wei, and how long.
    authorization: data.authorization ?? null
  } as const
}

export type TaskFundingView = NonNullable<ReturnType<typeof readTaskFundingView>>
