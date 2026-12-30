import type { RheaSwapToken } from './rhea-swap-model'

const WRAP_NEAR = 'wrap.near'
const WRAP_PROTOCOL_ASSET_ID = 'nep141:wrap.near'
const NEAR_TOKEN_LIST_CHAIN_ID = 900001
const WRAP_GAS = '50000000000000'
const FT_TRANSFER_DEPOSIT = '1'
const STORAGE_DEPOSIT_YOCTO = 1_250_000_000_000_000_000_000n
/**
 * NEAR buys attached gas up front at min_gas_purchase_price (0.001 NEAR / TGas)
 * and refunds what the call does not burn. Caps for simple methods keep the
 * required hold low; transfer calls must leave gas for receiver callbacks.
 */
const ATTACHED_GAS_CAP: Readonly<Record<string, bigint>> = Object.freeze({
  storage_deposit: 50_000_000_000_000n,
  near_deposit: 50_000_000_000_000n,
  ft_transfer: 30_000_000_000_000n,
  ft_transfer_call: 300_000_000_000_000n
})
const DEFAULT_ATTACHED_GAS_CAP = 150_000_000_000_000n
type NearAction =
  | Readonly<{ type: 'transfer'; deposit: string }>
  | Readonly<{
      type: 'functionCall'
      methodName: string
      args: Readonly<Record<string, unknown>> | readonly number[]
      gas: string
      deposit: string
    }>

export type NearWrapTransaction = Readonly<{
  receiverId: string
  actions: readonly NearAction[]
  signerId?: string
}>

function unsigned(value: string, label: string): bigint {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`RHEA Swap NEAR ${label} is invalid`)
  }
  return BigInt(value)
}

export function isNearWrapSwapSource(
  chainId: string,
  assetId: string,
  protocolAssetId: string,
  tokenIn: string
): boolean {
  if (chainId !== 'near:mainnet') return false
  const native = assetId === 'near:mainnet/slip44:397'
  const wrapped = assetId === 'near:mainnet/nep141:wrap.near'
  const wrapAddresses = ['wrap.near', 'nep141:wrap.near', 'near:mainnet/nep141:wrap.near']
  if (!native && !wrapped) {
    if (wrapAddresses.includes(tokenIn)) {
      throw new Error('RHEA Swap NEAR quote source does not match its asset')
    }
    return false
  }
  if (
    (native && protocolAssetId !== 'native' && protocolAssetId !== 'nep141:wrap.near') ||
    (wrapped && protocolAssetId !== 'nep141:wrap.near') ||
    ![...(native ? ['native', 'near'] : []), ...wrapAddresses].includes(tokenIn)
  ) {
    throw new Error('RHEA Swap NEAR quote source does not match its asset')
  }
  // Native NEAR wraps its shortfall. A valid wNEAR quote spends wNEAR and does not wrap.
  return native
}

function isNearWrapCatalogRow(token: RheaSwapToken): boolean {
  return (
    token.rheaChainId === 'near' &&
    token.tokenListChainId === NEAR_TOKEN_LIST_CHAIN_ID &&
    token.assetId === WRAP_PROTOCOL_ASSET_ID &&
    token.decimals === 24 &&
    (token.rheaAddress === WRAP_NEAR ||
      token.rheaAddress === WRAP_PROTOCOL_ASSET_ID ||
      token.contractAddress === WRAP_NEAR)
  )
}

function isPresentedNativeNear(token: RheaSwapToken): boolean {
  return token.symbol === 'NEAR' && token.name === 'NEAR' && token.contractAddress == null
}

/**
 * From-quote view of wrap.near. It shares wNEAR's protocol asset, so callers must
 * apply it after catalog parsing and must not write the result back to the cache.
 * An API row with isNative set still has to be renamed; the flag alone is not the
 * native holding.
 */
export function withNearNativeCatalogToken(
  tokens: readonly RheaSwapToken[]
): readonly RheaSwapToken[] {
  let changed = false
  const normalized = tokens.map(token => {
    if (!token.isNative || !isNearWrapCatalogRow(token) || isPresentedNativeNear(token)) {
      return token
    }
    changed = true
    return Object.freeze({
      ...token,
      isNative: true,
      contractAddress: null,
      symbol: 'NEAR',
      name: 'NEAR'
    })
  })
  if (normalized.some(token => token.isNative && isNearWrapCatalogRow(token))) {
    return changed ? normalized : tokens
  }
  const index = normalized.findIndex(
    token => isNearWrapCatalogRow(token) && token.rheaAddress === WRAP_NEAR && !token.isNative
  )
  const wrapped = index < 0 ? undefined : normalized[index]
  if (!wrapped) return normalized
  const native = Object.freeze({
    ...wrapped,
    derivedFromWrap: true,
    isNative: true,
    contractAddress: null,
    symbol: 'NEAR',
    name: 'NEAR'
  })
  return [...normalized.slice(0, index), native, ...normalized.slice(index)]
}

function isFunctionArgs(
  args: Readonly<Record<string, unknown>> | readonly number[]
): args is Readonly<Record<string, unknown>> {
  return !Array.isArray(args)
}

function transferAmount(action: NearAction): bigint {
  if (action.type !== 'functionCall') return 0n
  if (action.methodName !== 'ft_transfer' && action.methodName !== 'ft_transfer_call') return 0n
  if (!isFunctionArgs(action.args) || typeof action.args.amount !== 'string') {
    throw new Error('RHEA Swap NEAR wNEAR transfer amount is invalid')
  }
  return unsigned(action.args.amount, 'wNEAR transfer amount')
}

/**
 * wNEAR spends the fungible balance. Drop native funding from the provider batch and
 * keep the NEP-141 attached deposit at one yoctoNEAR.
 */
export function spendRheaSwapWrappedNear(transactions: readonly NearWrapTransaction[]): Readonly<{
  transactions: readonly NearWrapTransaction[]
  amountRaw: bigint
}> {
  let amountRaw = 0n
  const next = transactions.flatMap(transaction => {
    const actions = transaction.actions.flatMap(action => {
      if (action.type === 'transfer') return []
      if (action.methodName === 'near_deposit') return []
      amountRaw += transferAmount(action)
      if (
        action.type === 'functionCall' &&
        (action.methodName === 'ft_transfer' || action.methodName === 'ft_transfer_call') &&
        action.deposit !== FT_TRANSFER_DEPOSIT
      ) {
        return [Object.freeze({ ...action, deposit: FT_TRANSFER_DEPOSIT })]
      }
      return [action]
    })
    if (actions.length === 0) return []
    return [Object.freeze({ ...transaction, actions: Object.freeze(actions) })]
  })
  if (next.length === 0 || next.length > 16) {
    throw new Error('RHEA Swap NEAR wNEAR transfer is missing')
  }
  return Object.freeze({
    transactions: Object.freeze(next),
    amountRaw
  })
}

export interface NearSwapActionCost {
  readonly executionGas: string
  readonly sendNotSirGas: string
  readonly sendSirGas: string
}

export interface NearSwapNativeCostConfig {
  readonly actionReceiptCreation: NearSwapActionCost
  readonly transfer: NearSwapActionCost
  readonly functionCall: NearSwapActionCost
  readonly functionCallPerByte: NearSwapActionCost
}

function actionGas(cost: NearSwapActionCost, senderIsReceiver: boolean, label: string): bigint {
  return (
    unsigned(senderIsReceiver ? cost.sendSirGas : cost.sendNotSirGas, `${label} send gas`) +
    unsigned(cost.executionGas, `${label} execution gas`)
  )
}

function functionCallBytes(action: Extract<NearAction, { type: 'functionCall' }>): bigint {
  const argsBytes = Array.isArray(action.args)
    ? action.args.length
    : new TextEncoder().encode(JSON.stringify(action.args)).length
  return BigInt(new TextEncoder().encode(action.methodName).length + argsBytes)
}

/**
 * Native NEAR required to submit the whole batch. Prepaid gas and protocol send
 * and execution fees use the price the caller selects, which must already be the
 * higher of the block gas price and the minimum gas purchase price.
 */
export function nearSwapNativeRequiredYocto(
  transactions: readonly NearWrapTransaction[],
  gasPriceYocto: bigint,
  signerId: string,
  costs: NearSwapNativeCostConfig,
  extraExecutionGas = 0n
): bigint {
  if (gasPriceYocto < 0n || extraExecutionGas < 0n) {
    throw new Error('RHEA Swap NEAR gas price is invalid')
  }
  let required = 0n
  for (const transaction of transactions) {
    required += extraExecutionGas * gasPriceYocto
    const senderIsReceiver = signerId === transaction.receiverId
    required += actionGas(costs.actionReceiptCreation, senderIsReceiver, 'receipt') * gasPriceYocto
    for (const action of transaction.actions) {
      required += unsigned(action.deposit, 'attached deposit')
      if (action.type === 'transfer') {
        required += actionGas(costs.transfer, senderIsReceiver, 'transfer') * gasPriceYocto
        continue
      }
      const bytes = functionCallBytes(action)
      required += actionGas(costs.functionCall, senderIsReceiver, 'function call') * gasPriceYocto
      required +=
        actionGas(costs.functionCallPerByte, senderIsReceiver, 'function call byte') *
        bytes *
        gasPriceYocto
      required += unsigned(action.gas, 'gas') * gasPriceYocto
    }
  }
  return required
}

/** Prepaid gas the account must hold, excluding attached deposits. */
export function nearSwapPrepaidGasYocto(
  transactions: readonly NearWrapTransaction[],
  gasPriceYocto: bigint,
  signerId: string,
  costs: NearSwapNativeCostConfig,
  extraExecutionGas = 0n
): bigint {
  const required = nearSwapNativeRequiredYocto(
    transactions,
    gasPriceYocto,
    signerId,
    costs,
    extraExecutionGas
  )
  let deposits = 0n
  for (const transaction of transactions) {
    for (const action of transaction.actions) {
      deposits += unsigned(action.deposit, 'attached deposit')
    }
  }
  if (required < deposits) throw new Error('RHEA Swap NEAR prepaid gas is invalid')
  return required - deposits
}

/**
 * Native yocto that must stay outside amountIn. Covers the quote's attached
 * deposits, first wrap.near registration, prepaid gas, and the account storage
 * stake. Existing wNEAR is not spent; the full amount is wrapped from native NEAR.
 */
export function nearDirectNativeHoldYocto(
  input: Readonly<{
    transactions: readonly NearWrapTransaction[]
    amountIn: string
    registered: boolean
    gasPriceYocto: bigint
    signerId: string
    costs: NearSwapNativeCostConfig
    storageReserveYocto: bigint
    extraExecutionGas?: bigint
  }>
): bigint {
  if (input.storageReserveYocto < 0n) throw new Error('RHEA Swap NEAR storage reserve is invalid')
  const amount = unsigned(input.amountIn, 'source amount')
  const batch = prepareRheaSwapNativeNearBatch({
    transactions: input.transactions,
    amountIn: input.amountIn,
    wrappedBalanceRaw: '0',
    registered: input.registered
  })
  const required = nearSwapNativeRequiredYocto(
    batch,
    input.gasPriceYocto,
    input.signerId,
    input.costs,
    input.extraExecutionGas ?? 0n
  )
  const hold = required - amount + input.storageReserveYocto
  if (hold < 0n) throw new Error('RHEA Swap NEAR native hold is invalid')
  return hold
}

export function prependRheaSwapNearWrap(
  input: Readonly<{
    transactions: readonly NearWrapTransaction[]
    amountIn: string
    wrappedBalanceRaw: string
    registered: boolean
  }>
): readonly NearWrapTransaction[] {
  const amount = unsigned(input.amountIn, 'source amount')
  const balance = unsigned(input.wrappedBalanceRaw, 'wrapped balance')
  if (amount === 0n) throw new Error('RHEA Swap NEAR source amount is invalid')
  const shortfall = amount > balance ? amount - balance : 0n
  const required = shortfall + (input.registered ? 0n : STORAGE_DEPOSIT_YOCTO)

  let existingDeposit: bigint | null = null
  for (const [index, transaction] of input.transactions.entries()) {
    for (const action of transaction.actions) {
      if (action.type !== 'functionCall' || action.methodName !== 'near_deposit') continue
      if (
        existingDeposit !== null ||
        index !== 0 ||
        transaction.receiverId !== WRAP_NEAR ||
        transaction.actions.length !== 1 ||
        Array.isArray(action.args) ||
        Object.keys(action.args).length !== 0 ||
        !/^[1-9][0-9]*$/.test(action.gas) ||
        BigInt(action.gas) < BigInt(WRAP_GAS) ||
        !/^[1-9][0-9]*$/.test(action.deposit)
      ) {
        throw new Error('RHEA Swap NEAR existing wrap action is invalid')
      }
      existingDeposit = BigInt(action.deposit)
    }
  }
  if (existingDeposit !== null) {
    if (existingDeposit === required) return input.transactions
    const [wrapTransaction, ...rest] = input.transactions
    const [wrapAction, ...extraActions] = wrapTransaction?.actions ?? []
    if (
      !wrapTransaction ||
      !wrapAction ||
      extraActions.length > 0 ||
      wrapAction.type !== 'functionCall'
    ) {
      throw new Error('RHEA Swap NEAR existing wrap action is invalid')
    }
    return Object.freeze([
      Object.freeze({
        ...wrapTransaction,
        actions: Object.freeze([
          Object.freeze({
            ...wrapAction,
            deposit: required.toString()
          })
        ])
      }),
      ...rest
    ])
  }
  if (required === 0n) return input.transactions
  if (input.transactions.length >= 16) {
    throw new Error('RHEA Swap NEAR batch has no room for the wrap transaction')
  }
  return Object.freeze([
    Object.freeze({
      receiverId: WRAP_NEAR,
      actions: Object.freeze([
        Object.freeze({
          type: 'functionCall' as const,
          methodName: 'near_deposit',
          args: Object.freeze({}),
          gas: WRAP_GAS,
          deposit: required.toString()
        })
      ])
    }),
    ...input.transactions
  ])
}

function hasSwapCall(transactions: readonly NearWrapTransaction[]): boolean {
  return transactions.some(transaction =>
    transaction.actions.some(
      action =>
        action.type === 'functionCall' &&
        action.methodName !== 'near_deposit' &&
        action.methodName !== 'storage_deposit'
    )
  )
}

/**
 * Drop native funding that duplicates the wrap. NEP-141 transfers attach one
 * yoctoNEAR; the token amount stays in the arguments. A second Transfer of the
 * swap amount is not part of the swap.
 */
function stripProviderNativeFunding(
  transactions: readonly NearWrapTransaction[]
): readonly NearWrapTransaction[] {
  const dropNativeFunding = hasSwapCall(transactions)
  const next = transactions.flatMap((transaction): readonly NearWrapTransaction[] => {
    const actions = transaction.actions.flatMap((action): readonly NearAction[] => {
      if (action.type === 'transfer') return dropNativeFunding ? [] : [action]
      if (
        action.type === 'functionCall' &&
        (action.methodName === 'ft_transfer' || action.methodName === 'ft_transfer_call') &&
        action.deposit !== FT_TRANSFER_DEPOSIT
      ) {
        return [Object.freeze({ ...action, deposit: FT_TRANSFER_DEPOSIT })]
      }
      return [action]
    })
    if (actions.length === 0) return []
    return [Object.freeze({ ...transaction, actions: Object.freeze(actions) })]
  })
  return Object.freeze(next)
}

/** Cap attached gas on every Rhea NEAR batch that will be signed, including token sources. */
export function capRheaSwapAttachedGas(
  transactions: readonly NearWrapTransaction[]
): readonly NearWrapTransaction[] {
  return Object.freeze(
    transactions.map(transaction =>
      Object.freeze({
        ...transaction,
        actions: Object.freeze(
          transaction.actions.map(action => {
            if (action.type !== 'functionCall') return action
            const cap = ATTACHED_GAS_CAP[action.methodName] ?? DEFAULT_ATTACHED_GAS_CAP
            if (BigInt(action.gas) <= cap) return action
            return Object.freeze({ ...action, gas: cap.toString() })
          })
        )
      })
    )
  )
}

/**
 * Native NEAR batch that will be signed. Quotes sometimes copy the swap amount
 * onto ft_transfer deposits and attach 300 TGas. Keep the transfer-call gas:
 * the receiver may need it for downstream calls and callbacks, even when the
 * initial token transfer burns very little. The chain refunds unused gas.
 */
export function prepareRheaSwapNativeNearBatch(
  input: Readonly<{
    transactions: readonly NearWrapTransaction[]
    amountIn: string
    wrappedBalanceRaw: string
    registered: boolean
  }>
): readonly NearWrapTransaction[] {
  return capRheaSwapAttachedGas(
    prependRheaSwapNearWrap({
      ...input,
      transactions: stripProviderNativeFunding(input.transactions)
    })
  )
}
