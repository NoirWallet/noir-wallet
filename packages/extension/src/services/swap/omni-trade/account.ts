import {
  formatMcaWallet,
  McaAccountService,
  SwapSdkError
} from '@rhea-finance/cross-chain-aggregation-dex'
import { RHEA_API_URL, RHEA_MCA_MANAGER } from '@/config/intents'
import { resolveMcaSigner, type McaSigner } from '@/services/clients/crosschain-dex/protocol'
import type {
  OmniAccountState,
  OmniPaymentTransaction,
  OmniSetupFee
} from '@/services/swap/rhea/rhea-swap-model'
import { InFlightRequests } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import {
  feeContracts,
  fundingAssets,
  fundingQuote,
  paymentAmount,
  paymentFailed,
  units,
  type FundingRoute
} from '@/services/swap/omni-trade/funding'
import type { OmniAccountAction } from '@/core/swap/rhea-swap-request'

export interface OmniWalletContext {
  unlockEpoch: string
  quoteHandle: string
  walletId: string
  accountId: string
  fromChain: string
  sender: string
  rpcUrl: string
  assertActive: () => Promise<void>
  signMessage: (message: string) => Promise<string>
  payment: (chainId: string) => Promise<OmniPaymentContext>
}

export interface OmniPaymentContext {
  assertActive: () => Promise<void>
  balance: (tokenAddress: string) => Promise<string>
  fund: (input: {
    tokenAddress: string
    amount: string
    depositAddress: string
    deadline: number
    beforeBroadcast: () => Promise<void>
  }) => Promise<OmniPaymentTransaction>
}

type Receipt =
  | { kind: 'creating'; depositAddress: string; transaction?: OmniPaymentTransaction }
  | { kind: 'upgrading'; mcaAccountId: string; batchId?: string }

export interface OmniReceiptStore {
  get(key: string): Promise<Receipt | null>
  put(key: string, receipt: Receipt): Promise<void>
  delete(key: string): Promise<void>
}

interface FundingReview extends FundingRoute {
  amount: string
  fee: string
}

type Review = Pick<OmniWalletContext, 'fromChain' | 'unlockEpoch' | 'quoteHandle'> & {
  expires: number
} & (
    | { kind: 'create'; choices: FundingReview[] }
    | { kind: 'upgrade'; mcaAccountId: string; amount: string; latestHash: string }
  )

const reviews = new Map<string, Review>()
const pending = new InFlightRequests<OmniAccountState>()

function pendingState(receipt: Receipt): OmniAccountState {
  return receipt.kind === 'creating' && receipt.transaction
    ? { kind: 'creating', transaction: receipt.transaction }
    : { kind: receipt.kind }
}

async function reviewFunding(
  context: OmniWalletContext,
  accounts: McaAccountService,
  key: string,
  wallet: unknown
): Promise<OmniAccountState> {
  const preview = JSON.stringify({ w: [wallet], b: { r: 'BurrowRegisterAndSupply' }, s: ['00'] })
  const costs = Object.values(feeContracts).map(async feeTokenId => {
    const fee = await accounts.getCreateMcaFee(feeTokenId)
    const output = await paymentAmount(context.rpcUrl, feeTokenId, fee)
    return { feeTokenId, fee, output }
  })
  const settlements = (await Promise.allSettled(costs)).flatMap(result =>
    result.status === 'fulfilled' ? [result.value] : []
  )
  const solana = context.fromChain === 'solana'
  const networks = [...fundingAssets].filter(
    ([chainId]) => chainId.startsWith('solana:') === solana
  )
  const results = await Promise.all(
    networks.map(async ([chainId, assets]) => {
      const payment = await context.payment(chainId).catch(() => null)
      if (!payment) return []
      return Promise.all(
        assets.map(async source => {
          const balance = payment
            .balance(source.tokenAddress)
            .then(units)
            .catch(() => undefined)
          const preferred = source.token === 'USDC' ? feeContracts.USDC : feeContracts.USDT
          const routes = [...settlements].sort(
            (left, right) =>
              Number(right.feeTokenId === preferred) - Number(left.feeTokenId === preferred)
          )
          let choice: FundingReview | undefined
          for (const settlement of routes) {
            const route = { chainId, source, ...settlement }
            const quote = await fundingQuote(context.sender, route, preview, true).catch(() => null)
            if (quote) {
              choice = { ...route, amount: quote.amount }
              break
            }
          }
          const fee: OmniSetupFee = {
            chainId,
            token: source.token,
            decimals: source.decimals,
            amount: choice?.amount,
            balance: await balance
          }
          return { choice, fee }
        })
      )
    })
  )
  const options = results.flat()
  const choices = options.flatMap(({ choice }) => (choice ? [choice] : []))
  if (!choices.length) throw new Error('MCA setup fee unavailable on this network')
  await context.assertActive()
  reviews.set(key, {
    kind: 'create',
    unlockEpoch: context.unlockEpoch,
    quoteHandle: context.quoteHandle,
    fromChain: context.fromChain,
    expires: Date.now() + 300000,
    choices
  })
  function rank(fee: OmniSetupFee) {
    if (!fee.amount) return 3
    if (fee.balance === undefined) return 1
    return BigInt(fee.balance) >= BigInt(fee.amount) ? 0 : 2
  }
  const fees = options
    .map(option => option.fee)
    .sort(
      (left, right) =>
        rank(left) - rank(right) ||
        Number(right.chainId === `eip155:${context.fromChain}`) -
          Number(left.chainId === `eip155:${context.fromChain}`)
    )
  return { kind: 'create', fees }
}

export async function resolveOmniAccount(
  context: OmniWalletContext,
  action: OmniAccountAction,
  store: OmniReceiptStore
): Promise<OmniAccountState> {
  const identity = resolveMcaSigner(context)
  const { chain, identityKey } = identity
  if (
    !context.walletId ||
    !context.accountId ||
    !context.rpcUrl ||
    (chain === 'evm' && !/^[1-9]\d*$/.test(context.fromChain))
  ) {
    throw new Error('Invalid MCA wallet context')
  }
  const key = JSON.stringify([
    'mainnet',
    context.walletId,
    context.accountId,
    chain,
    identityKey,
    RHEA_MCA_MANAGER
  ])
  const active = pending.get(key)
  if (active) {
    const state = await active
    await context.assertActive()
    if (state.kind !== 'create') return state
    return resolveOmniAccount(context, { kind: 'check' }, store)
  }
  const wallet = { ...context, sender: identityKey }
  const requested = { ...action }
  return pending.start([key], () => resolveAccount(wallet, requested, store, key, identity))
}

async function resolveAccount(
  context: OmniWalletContext,
  action: OmniAccountAction,
  store: OmniReceiptStore,
  key: string,
  identity: McaSigner
): Promise<OmniAccountState> {
  await context.assertActive()
  const review = reviews.get(key)
  reviews.delete(key)
  for (const [scope, entry] of reviews) if (entry.expires <= Date.now()) reviews.delete(scope)
  const receipt = await store.get(key)
  let intent: Receipt | undefined
  let mcaAccountId: string | null = null
  const accounts = new McaAccountService({
    accountManager: RHEA_MCA_MANAGER,
    rpcUrl: context.rpcUrl,
    relayerBaseUrl: RHEA_API_URL,
    timeoutMs: 6000,
    fetch: async (url, init) => {
      if (url === `${RHEA_API_URL}/multichain_lending_requests` && init?.method === 'POST') {
        if (!mcaAccountId || action.kind !== 'upgrade') throw new Error('Unexpected MCA upgrade')
        await context.assertActive()
        const marker = { kind: 'upgrading' as const, mcaAccountId }
        await store.put(key, marker)
        intent = marker
      }
      return request(url, {
        ...init,
        responseType: 'response',
        acceptHttpErrors: 'status-only',
        errorDetails: false
      })
    }
  })
  const signer = {
    ...identity,
    async getIdentityKey() {
      await context.assertActive()
      return identity.identityKey
    },
    signMessage: context.signMessage
  }
  try {
    mcaAccountId = await accounts.getMcaByWallet(identity)
    if (receipt?.kind === 'creating' && !mcaAccountId) {
      if (!(await paymentFailed(receipt.depositAddress))) return pendingState(receipt)
      mcaAccountId = await accounts.getMcaByWallet(identity)
    }
    if (receipt?.kind === 'upgrading') {
      if (mcaAccountId !== receipt.mcaAccountId) return pendingState(receipt)
      if (receipt.batchId) {
        try {
          await accounts.waitForMcaUpgrade(mcaAccountId, receipt.batchId, { timeoutMs: 1 })
        } catch (error) {
          if (!(error instanceof SwapSdkError && error.code === 'BROADCAST_FAILED'))
            return pendingState(receipt)
        }
      } else if ((await accounts.getMcaUpgradeStatus(mcaAccountId)).needsUpgrade)
        return pendingState(receipt)
    }
  } catch (error) {
    if (receipt) return pendingState(receipt)
    throw error
  }
  if (receipt) await store.delete(key)
  const approved =
    !receipt &&
    review?.fromChain === context.fromChain &&
    review.expires > Date.now() &&
    review.unlockEpoch === context.unlockEpoch &&
    review.quoteHandle === context.quoteHandle
  if (!mcaAccountId && action.kind === 'create' && !receipt) {
    const choice =
      approved && review.kind === 'create'
        ? review.choices.find(
            entry => entry.chainId === action.chainId && entry.source.token === action.token
          )
        : undefined
    if (!choice || choice.amount !== action.maxAmount) throw new Error('Refresh the MCA setup fee')
    const { source, feeTokenId, fee, output } = choice
    const payment = await context.payment(choice.chainId)
    try {
      const result = await accounts.createMca({
        ...signer,
        feeTokenId,
        maxFeeAmount: fee,
        async beforeSign(plan) {
          if (plan.feeAmount !== fee) throw new Error('MCA setup fee changed')
          await payment.assertActive()
        },
        funding: {
          async fund(plan) {
            const quote = await fundingQuote(context.sender, choice, plan.customRecipientMsg, false)
            if (BigInt(quote.amount) > BigInt(action.maxAmount))
              throw new Error('MCA payment exceeds review')
            const [balance, currentFee, currentOutput, bound] = await Promise.all([
              payment.balance(source.tokenAddress),
              accounts.getCreateMcaFee(feeTokenId),
              paymentAmount(context.rpcUrl, feeTokenId, fee),
              accounts.getMcaByWallet(identity)
            ])
            if (bound || currentFee !== fee || currentOutput !== output)
              throw new Error('MCA setup changed')
            if (BigInt(units(balance)) < BigInt(quote.amount))
              throw new Error('Insufficient MCA payment balance')
            await context.assertActive()
            if (Date.now() >= quote.deadline) throw new Error('MCA payment expired')
            const marker = { kind: 'creating' as const, depositAddress: quote.depositAddress }
            const transaction = await payment.fund({
              ...quote,
              async beforeBroadcast() {
                if (intent || Date.now() >= quote.deadline) throw new Error('Invalid MCA payment')
                await store.put(key, marker)
                intent = marker
              }
            })
            intent = { ...marker, transaction }
            await store.put(key, intent)
            return { txHash: transaction.hash }
          }
        }
      })
      if (result.status === 'submitted') return intent ? pendingState(intent) : { kind: 'creating' }
      mcaAccountId = result.mcaAccountId
    } catch (error) {
      if (intent) return pendingState(intent)
      throw error
    }
  }
  if (!mcaAccountId)
    return reviewFunding(
      context,
      accounts,
      key,
      formatMcaWallet(identity.chain, identity.identityKey)
    )
  const version = await accounts.getMcaUpgradeStatus(mcaAccountId)
  if (!version.needsUpgrade) return { kind: 'ready', mcaAccountId }
  if (action.kind !== 'upgrade' || receipt) {
    const amount = units(await accounts.getMcaUpgradeFee())
    reviews.set(key, {
      kind: 'upgrade',
      unlockEpoch: context.unlockEpoch,
      quoteHandle: context.quoteHandle,
      mcaAccountId,
      amount,
      latestHash: version.latestHash,
      fromChain: context.fromChain,
      expires: Date.now() + 300000
    })
    return { kind: 'upgrade', amount }
  }
  if (
    !approved ||
    review.kind !== 'upgrade' ||
    review.amount !== action.maxAmount ||
    review.mcaAccountId !== mcaAccountId ||
    review.latestHash !== version.latestHash
  ) {
    throw new Error('Refresh the MCA upgrade fee')
  }
  try {
    const result = await accounts.upgradeMca({
      ...signer,
      mcaAccountId,
      maxFeeAmount: action.maxAmount
    })
    if (result.status === 'up-to-date') return { kind: 'ready', mcaAccountId }
    await store.put(key, { kind: 'upgrading', mcaAccountId, batchId: result.batchId })
    return { kind: 'upgrading' }
  } catch (error) {
    if (intent) return pendingState(intent)
    throw error
  }
}
