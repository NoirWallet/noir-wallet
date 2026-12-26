import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import {
  createFourMemeBscRpc,
  isEmptyFourMemeAddress,
  fourMemeTokenAmountRaw,
  readFourMemeNativeBalance,
  readFourMemeZecBalance
} from './bsc'
import { executeFourMemeBuild, parseFourMemeBuild, type FourMemeBuild } from './execute'
import { fourMemeBuildDigest } from './digest'
import { deriveFourMemeReceivingAddress } from './keyring'
import { FOUR_MEME_BSC_ZEC_DECIMALS, FOUR_MEME_CHAIN_ID } from './origin'
import { parseFourMemeUnits } from './units'
import { estimateFourMemeReceivingNativeCost, fourMemeShieldFailure } from './gas-estimate'
import {
  isFourMemeOmniTradeFailed,
  readFourMemeOmniTradeStatus,
  reportFourMemeOmniTrade
} from './order-status'
import { readFourMemeMcaAccountId } from './mca-lookup'
import { isGasStationBalanceError } from './gas'
import { fourMemeApprovalSessionKey, readFourMemeApproval, writeFourMemeApproval } from './session'
import type { FourMemeParams, FourMemeScope } from './params'
import {
  deleteFourMemeStatus,
  isBlockingFourMemeRequest,
  readFourMemeBatch,
  readFourMemeStatus,
  withFourMemeBatchLock,
  writeFourMemeBatch,
  writeFourMemeExecutionDiagnostic,
  writeFourMemeStatus,
  type FourMemeDirection,
  type FourMemeReceivingRecord,
  type FourMemeStatusName
} from './store'

const repository = new IndexedDbStorageV2Repository()
const TERMINAL_STATUSES = new Set<FourMemeStatusName>(['completed'])

export type { FourMemeParams, FourMemeScope }
export {
  hasFourMemeExecutionScope,
  hasFourMemeQuoteScope,
  isFourMemeMcaMethod,
  isFourMemeQueryMethod,
  parseFourMemeParams,
  readFourMemeApprove,
  readFourMemeExecution,
  readFourMemeMcaFunding,
  readFourMemeMcaSetupQuote,
  readFourMemeMcaSetupStatus,
  readFourMemeQuery,
  readFourMemeQuote,
  readFourMemeSignMessage,
  readFourMemeStatusUpdate
} from './params'

export function requireMainnet(): void {
  if (DEFAULT_NETWORK !== 'mainnet') {
    throw new ShieldProviderError(4200, 'four.meme Shield is available only in Mainnet Mode.')
  }
}

/** Any connected Shield dApp may use this path. The handler already checks origin and connection. */
export function requireOrigin(origin: string): void {
  if (typeof origin !== 'string' || origin.length === 0) {
    throw new ShieldProviderError(4100, 'This site is not authorized for Shield.')
  }
}

export async function requireSoftwareAccount(scope: FourMemeScope): Promise<number> {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  const keyDomain = snapshot?.keyDomains.find(item => item.id === scope.keyDomainId)
  const account = snapshot?.accounts.find(
    item => item.id === scope.accountId && item.keyDomainId === scope.keyDomainId
  )
  if (!keyDomain || keyDomain.source.kind !== 'software' || !account) {
    throw new ShieldProviderError(4100, 'Shield requires an unlocked software EVM account.')
  }
  return account.accountIndex
}

function publicReceiving(record: FourMemeReceivingRecord, referenceId: string) {
  return Object.freeze({
    address: record.address,
    subAccountId: record.subAccountId,
    chain: FOUR_MEME_CHAIN_ID,
    referenceId
  })
}

export async function persistStatus(
  scope: FourMemeScope,
  direction: FourMemeDirection,
  record: {
    status: FourMemeStatusName
    referenceId: string
    requestId?: string
    transactionHash?: string
    receivingBalanceRaw?: string
    reportRecordId?: string
    depositAddress?: string
    amount?: string
    estimatedOut?: string
  }
): Promise<void> {
  const stored = await readFourMemeStatus(
    scope.network,
    scope.keyDomainId,
    scope.accountId,
    direction,
    record.referenceId,
    record.requestId
  )
  if (
    record.requestId &&
    stored &&
    TERMINAL_STATUSES.has(stored.status) &&
    stored.status !== record.status
  ) {
    return
  }
  await writeFourMemeStatus(scope.network, scope.keyDomainId, scope.accountId, direction, {
    ...record,
    ...(record.transactionHash || !stored?.transactionHash
      ? {}
      : { transactionHash: stored.transactionHash }),
    ...(record.receivingBalanceRaw || !stored?.receivingBalanceRaw
      ? {}
      : { receivingBalanceRaw: stored.receivingBalanceRaw }),
    ...(record.reportRecordId || !stored?.reportRecordId
      ? {}
      : { reportRecordId: stored.reportRecordId }),
    ...(record.depositAddress || !stored?.depositAddress
      ? {}
      : { depositAddress: stored.depositAddress }),
    ...(record.amount || !stored?.amount ? {} : { amount: stored.amount }),
    ...(record.estimatedOut || !stored?.estimatedOut ? {} : { estimatedOut: stored.estimatedOut })
  })
}

function fourMemeEstimatedOutRaw(
  direction: FourMemeDirection,
  estimatedReceived: string | undefined
): string | undefined {
  if (!estimatedReceived) return undefined
  try {
    return parseFourMemeUnits(estimatedReceived, direction === 'shield' ? 8 : 18)
  } catch {
    return undefined
  }
}

async function recoverVisibleAddresses(scope: FourMemeScope, accountIndex: number): Promise<void> {
  const rpc = createFourMemeBscRpc()
  const batch = await readFourMemeBatch(scope.network, scope.keyDomainId, scope.accountId)
  if (batch.records.length > 0 || batch.recovered.length > 0) return
  const recovered: FourMemeReceivingRecord[] = []
  let empty = 0
  for (let index = 0; empty < 20; index += 1) {
    const address = await deriveFourMemeReceivingAddress({
      keyDomainId: scope.keyDomainId,
      accountIndex,
      addressIndex: index
    })
    if (await isEmptyFourMemeAddress(rpc, address)) {
      empty += 1
      continue
    }
    empty = 0
    recovered.push({
      createdAt: Date.now(),
      referenceId: '',
      index,
      address,
      subAccountId: `fourmeme:${accountIndex}:${index}`
    })
  }
  if (recovered.length === 0) return
  await writeFourMemeBatch(scope.network, scope.keyDomainId, scope.accountId, {
    nextIndex: recovered[recovered.length - 1]!.index + 1,
    records: [],
    recovered
  })
}

export async function getFourMemeReceivingAddress(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly fourMeme: FourMemeParams
}): Promise<ReturnType<typeof publicReceiving>> {
  requireMainnet()
  requireOrigin(input.origin)
  const accountIndex = await requireSoftwareAccount(input.scope)
  return withFourMemeBatchLock(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    async () => {
      await recoverVisibleAddresses(input.scope, accountIndex)
      const batch = await readFourMemeBatch(
        input.scope.network,
        input.scope.keyDomainId,
        input.scope.accountId
      )
      const existing = batch.records.find(
        record => record.referenceId === input.fourMeme.referenceId
      )
      if (existing) {
        const address = await deriveFourMemeReceivingAddress({
          keyDomainId: input.scope.keyDomainId,
          accountIndex,
          addressIndex: existing.index
        })
        return publicReceiving({ ...existing, address }, input.fourMeme.referenceId)
      }
      const index = batch.nextIndex
      const address = await deriveFourMemeReceivingAddress({
        keyDomainId: input.scope.keyDomainId,
        accountIndex,
        addressIndex: index
      })
      const record: FourMemeReceivingRecord = {
        createdAt: Date.now(),
        referenceId: input.fourMeme.referenceId,
        index,
        address,
        subAccountId: `fourmeme:${accountIndex}:${index}`
      }
      await writeFourMemeBatch(
        input.scope.network,
        input.scope.keyDomainId,
        input.scope.accountId,
        {
          nextIndex: index + 1,
          records: [...batch.records, record],
          recovered: batch.recovered
        }
      )
      return publicReceiving(record, input.fourMeme.referenceId)
    }
  )
}

export async function getFourMemeBalance(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly fourMeme: FourMemeParams
}) {
  const receiving = await getFourMemeReceivingAddress(input)
  const balance = await readFourMemeZecBalance(createFourMemeBscRpc(), receiving.address)
  const stored = await readFourMemeStatus(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    'shield',
    input.fourMeme.referenceId
  )
  if (
    balance.raw === '0' &&
    (!stored || stored.status === 'awaiting-deposit' || stored.status === 'ready-to-shield')
  ) {
    await persistStatus(input.scope, 'shield', {
      status: 'awaiting-deposit',
      referenceId: input.fourMeme.referenceId
    })
  }
  return Object.freeze({
    amount: balance.amount,
    ...(balance.depositStatus ? { depositStatus: balance.depositStatus } : {}),
    ...(balance.transactionHash ? { transactionHash: balance.transactionHash } : {})
  })
}

async function refreshFourMemeStatus(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly params: FourMemeParams
  readonly stored: {
    status: FourMemeStatusName
    requestId?: string
    transactionHash?: string
    receivingBalanceRaw?: string
    reportRecordId?: string
    depositAddress?: string
    amount?: string
    estimatedOut?: string
    updatedAt: number
  }
}): Promise<FourMemeStatusName> {
  if (TERMINAL_STATUSES.has(input.stored.status) || input.stored.status === 'failed') {
    return input.stored.status
  }
  if (
    input.stored.status !== 'bridging' &&
    input.stored.status !== 'confirming' &&
    input.stored.status !== 'confidential-processing'
  ) {
    return input.stored.status
  }
  if (!input.stored.transactionHash) return input.stored.status
  if (input.direction === 'shield') {
    const receipt = await createFourMemeBscRpc().getTransactionReceipt(input.stored.transactionHash)
    if (receipt?.status === 'failed') {
      await persistStatus(input.scope, 'shield', {
        status: 'failed',
        referenceId: input.params.referenceId,
        ...(input.stored.requestId ? { requestId: input.stored.requestId } : {}),
        transactionHash: input.stored.transactionHash
      })
      return 'failed'
    }
  }
  const reportRecordId =
    input.stored.reportRecordId ??
    (await reportStoredFourMemeOmniTrade({
      origin: input.origin,
      scope: input.scope,
      direction: input.direction,
      params: input.params,
      stored: input.stored
    }))
  if (!reportRecordId) return input.stored.status
  let orderStatus
  try {
    orderStatus = await readFourMemeOmniTradeStatus(reportRecordId)
  } catch {
    return input.stored.status
  }
  if (orderStatus === 'completed' || isFourMemeOmniTradeFailed(orderStatus)) {
    const status = orderStatus === 'completed' ? 'completed' : 'failed'
    await persistStatus(input.scope, input.direction, {
      status,
      referenceId: input.params.referenceId,
      ...(input.stored.requestId ? { requestId: input.stored.requestId } : {}),
      transactionHash: input.stored.transactionHash,
      reportRecordId
    })
    return status
  }
  if (!input.stored.reportRecordId) {
    await persistStatus(input.scope, input.direction, {
      status: input.stored.status,
      referenceId: input.params.referenceId,
      ...(input.stored.requestId ? { requestId: input.stored.requestId } : {}),
      transactionHash: input.stored.transactionHash,
      reportRecordId
    })
  }
  return input.stored.status
}

async function reportStoredFourMemeOmniTrade(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly params: FourMemeParams
  readonly stored: {
    status: FourMemeStatusName
    requestId?: string
    transactionHash?: string
    depositAddress?: string
    amount?: string
    estimatedOut?: string
  }
}): Promise<string | undefined> {
  if (!input.stored.transactionHash) return undefined
  try {
    const receiving = await getFourMemeReceivingAddress({
      origin: input.origin,
      scope: input.scope,
      fourMeme: input.params
    })
    const shielded = await readShieldedAddress(input.scope)
    let mcaAccountId: string | null = null
    try {
      mcaAccountId = await readFourMemeMcaAccountId(receiving.address)
    } catch {
      mcaAccountId = null
    }
    const reportRecordId = await reportFourMemeOmniTrade({
      direction: input.direction,
      ...(input.stored.amount ? { amount: input.stored.amount } : {}),
      sender: input.direction === 'shield' ? receiving.address : shielded,
      recipient: input.direction === 'shield' ? shielded : receiving.address,
      sourceHash: input.stored.transactionHash,
      ...(input.stored.depositAddress ? { depositAddress: input.stored.depositAddress } : {}),
      ...(input.stored.estimatedOut ? { estimatedOut: input.stored.estimatedOut } : {}),
      mcaAccountId
    })
    if (reportRecordId) {
      await persistStatus(input.scope, input.direction, {
        status: input.stored.status,
        referenceId: input.params.referenceId,
        ...(input.stored.requestId ? { requestId: input.stored.requestId } : {}),
        transactionHash: input.stored.transactionHash,
        reportRecordId,
        ...(input.stored.amount ? { amount: input.stored.amount } : {}),
        ...(input.stored.estimatedOut ? { estimatedOut: input.stored.estimatedOut } : {}),
        ...(input.stored.depositAddress ? { depositAddress: input.stored.depositAddress } : {})
      })
    }
    return reportRecordId
  } catch {
    return undefined
  }
}

export async function getFourMemeShieldStatus(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly params: FourMemeParams & { readonly requestId?: string }
}) {
  requireMainnet()
  requireOrigin(input.origin)
  await requireSoftwareAccount(input.scope)
  const stored = await readFourMemeStatus(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.direction,
    input.params.referenceId,
    input.params.requestId
  )
  if (stored) {
    const status = await refreshFourMemeStatus({ ...input, stored })
    const latest = await readFourMemeStatus(
      input.scope.network,
      input.scope.keyDomainId,
      input.scope.accountId,
      input.direction,
      input.params.referenceId,
      input.params.requestId ?? stored.requestId
    )
    return Object.freeze({
      status,
      referenceId: input.params.referenceId,
      ...(latest?.requestId ? { requestId: latest.requestId } : {}),
      ...(latest?.transactionHash ? { transactionHash: latest.transactionHash } : {})
    })
  }
  if (input.params.requestId) {
    if (input.direction === 'unshield') {
      return Object.freeze({ status: 'ready-to-shield', referenceId: input.params.referenceId })
    }
    const receiving = await getFourMemeReceivingAddress({
      origin: input.origin,
      scope: input.scope,
      fourMeme: input.params
    })
    const balance = await readFourMemeZecBalance(createFourMemeBscRpc(), receiving.address)
    return Object.freeze({
      status: balance.raw === '0' ? 'awaiting-deposit' : 'ready-to-shield',
      referenceId: input.params.referenceId
    })
  }
  if (input.direction === 'unshield') {
    return Object.freeze({ status: 'ready-to-shield', referenceId: input.params.referenceId })
  }
  const receiving = await getFourMemeReceivingAddress({
    origin: input.origin,
    scope: input.scope,
    fourMeme: input.params
  })
  const balance = await readFourMemeZecBalance(createFourMemeBscRpc(), receiving.address)
  const status = balance.raw === '0' ? 'awaiting-deposit' : 'ready-to-shield'
  await persistStatus(input.scope, 'shield', {
    status,
    referenceId: input.params.referenceId,
    ...(balance.transactionHash ? { transactionHash: balance.transactionHash } : {})
  })
  return Object.freeze({
    status,
    referenceId: input.params.referenceId,
    ...(balance.transactionHash ? { transactionHash: balance.transactionHash } : {})
  })
}

export async function readShieldedAddress(scope: FourMemeScope): Promise<string> {
  const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
  const shielded = account?.addresses?.shielded
  if (typeof shielded !== 'string' || shielded.length === 0) {
    throw new ShieldProviderError(4100, 'The current account has no Shielded address.')
  }
  return shielded
}

export function parseReview(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, 'Shield review is invalid.')
  }
  const record = value as Record<string, unknown>
  const review: Record<string, string> = {}
  for (const key of [
    'estimatedReceived',
    'estimatedTime',
    'totalFee',
    'requiresMcaSetup',
    'requiresGasBootstrap',
    'mcaSetupFeeBnb',
    'mcaSetupFeeZec',
    'payerAddress',
    'expiresAt'
  ]) {
    const field = record[key]
    if (typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') {
      review[key] = String(field)
    }
  }
  if (!review.estimatedReceived || !review.estimatedTime || !review.totalFee || !review.expiresAt) {
    throw new ShieldProviderError(-32602, 'Shield review is invalid.')
  }
  return review
}

const REUSABLE_FOUR_MEME_STATUSES = new Set([
  'funding-gas',
  'setting-up-account',
  'bridging',
  'confidential-processing',
  'confirming',
  'completed'
])

function reusableFourMemeReport(
  direction: FourMemeDirection,
  referenceId: string,
  requestId: string,
  stored: Awaited<ReturnType<typeof readFourMemeStatus>>
) {
  if (!stored) return null
  if (
    stored.status !== 'completed' &&
    !stored.transactionHash &&
    !REUSABLE_FOUR_MEME_STATUSES.has(stored.status)
  ) {
    return null
  }
  return Object.freeze({
    id: `${direction}:${referenceId}:${requestId}`,
    status: stored.status,
    referenceId,
    requestId,
    ...(stored.transactionHash ? { transactionHash: stored.transactionHash } : {})
  })
}

/** Return a stored in-progress or completed request without quoting again. */
export async function readReusableFourMemeExecution(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly params: FourMemeParams
  readonly requestId: string
}) {
  requireMainnet()
  requireOrigin(input.origin)
  await requireSoftwareAccount(input.scope)
  return reusableFourMemeReport(
    input.direction,
    input.params.referenceId,
    input.requestId,
    await readFourMemeStatus(
      input.scope.network,
      input.scope.keyDomainId,
      input.scope.accountId,
      input.direction,
      input.params.referenceId,
      input.requestId
    )
  )
}

export async function executeFourMemeShield(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
  readonly requestId: string
  readonly quoteId?: string
  readonly build: unknown
  readonly review: unknown
  readonly requestApproval?: (
    action: 'shieldReceive' | 'shieldTransfer',
    summary: Readonly<Record<string, string>>
  ) => Promise<boolean>
  readonly verifySite: () => Promise<void>
}) {
  requireMainnet()
  requireOrigin(input.origin)
  const accountIndex = await requireSoftwareAccount(input.scope)
  const reusable = reusableFourMemeReport(
    input.direction,
    input.params.referenceId,
    input.requestId,
    await readFourMemeStatus(
      input.scope.network,
      input.scope.keyDomainId,
      input.scope.accountId,
      input.direction,
      input.params.referenceId,
      input.requestId
    )
  )
  if (reusable) return reusable
  const receiving = await getFourMemeReceivingAddress({
    origin: input.origin,
    scope: input.scope,
    fourMeme: input.params
  })
  const shielded = await readShieldedAddress(input.scope)
  let build: FourMemeBuild
  try {
    build = parseFourMemeBuild(input.build)
  } catch {
    throw new ShieldProviderError(-32602, 'Shield build is invalid.')
  }
  if (
    (input.quoteId !== undefined && build.quoteId !== input.quoteId) ||
    build.direction !== input.direction ||
    build.referenceId !== input.params.referenceId ||
    build.amount !== input.amount
  ) {
    throw new ShieldProviderError(-32602, 'Shield build does not match the request.')
  }
  const { digest: _digest, ...unsigned } = build
  if (fourMemeBuildDigest(unsigned) !== build.digest) {
    throw new ShieldProviderError(-32602, 'Shield build digest does not match.')
  }
  const review = parseReview(input.review)
  if (Number(review.expiresAt) <= Date.now()) {
    throw new ShieldProviderError(-32602, 'Shield quote has expired.')
  }
  const rpc = createFourMemeBscRpc()
  if (input.direction === 'shield') {
    const balance = await readFourMemeZecBalance(rpc, receiving.address)
    if (BigInt(balance.raw) < fourMemeTokenAmountRaw(input.amount, FOUR_MEME_BSC_ZEC_DECIMALS)) {
      await persistStatus(input.scope, 'shield', {
        status: BigInt(balance.raw) <= 0n ? 'awaiting-deposit' : 'failed',
        referenceId: input.params.referenceId,
        requestId: input.requestId
      })
      throw new ShieldProviderError(-32602, 'Shield amount exceeds the receiving address balance.')
    }
  }
  const reviewTransactions = [
    ...(build.approve && input.direction === 'shield' ? [build.approve] : []),
    ...(build.transaction ? [build.transaction] : [])
  ]
  let native: bigint
  let estimatedFee: bigint
  try {
    native = await readFourMemeNativeBalance(rpc, receiving.address)
    estimatedFee =
      reviewTransactions.length > 0
        ? await estimateFourMemeReceivingNativeCost(rpc, receiving.address, reviewTransactions)
        : 0n
  } catch (error) {
    throw fourMemeShieldFailure(error)
  }
  const gasSource =
    reviewTransactions.length > 0
      ? native >= estimatedFee
        ? 'BNB'
        : 'Noir Gas Station'
      : native > 0n
        ? 'BNB'
        : 'Noir Gas Station'
  const from = input.direction === 'shield' ? receiving.address : shielded
  const to = input.direction === 'shield' ? shielded : receiving.address
  const stored = await readFourMemeStatus(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.direction,
    input.params.referenceId,
    input.requestId
  )
  if (stored && (stored.status === 'completed' || stored.transactionHash)) {
    return Object.freeze({
      id: `${input.direction}:${input.params.referenceId}:${input.requestId}`,
      status: stored.status,
      referenceId: input.params.referenceId,
      requestId: input.requestId,
      ...(stored.transactionHash ? { transactionHash: stored.transactionHash } : {})
    })
  }
  const latest = await readFourMemeStatus(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.direction,
    input.params.referenceId
  )
  if (
    latest?.status === 'awaiting-gas' &&
    latest.requestId &&
    latest.requestId !== input.requestId
  ) {
    await deleteFourMemeStatus(
      input.scope.network,
      input.scope.keyDomainId,
      input.scope.accountId,
      input.direction,
      input.params.referenceId,
      latest.requestId
    )
  } else if (isBlockingFourMemeRequest(latest, input.requestId)) {
    throw new ShieldProviderError(-32602, 'A Shield request is already in progress.')
  }
  const sessionKey = fourMemeApprovalSessionKey({
    origin: input.origin,
    scope: input.scope,
    direction: input.direction,
    referenceId: input.params.referenceId,
    requestId: input.requestId,
    amount: input.amount,
    from,
    to
  })
  const approvedUntil = readFourMemeApproval(sessionKey)
  if (approvedUntil <= Date.now()) {
    await persistStatus(input.scope, input.direction, {
      status: 'awaiting-approval',
      referenceId: input.params.referenceId,
      requestId: input.requestId
    })
    if (!input.requestApproval) {
      await persistStatus(input.scope, input.direction, {
        status: 'failed',
        referenceId: input.params.referenceId,
        requestId: input.requestId
      })
      throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
    }
    let approved = false
    try {
      approved = await input.requestApproval(
        input.direction === 'shield' ? 'shieldReceive' : 'shieldTransfer',
        Object.freeze({
          layer: 'four-meme',
          amount: input.amount,
          symbol: 'ZEC',
          chainName: 'BNB Chain',
          sourceAddress: from,
          destinationAddress: to,
          destinationChainName: input.direction === 'shield' ? 'Zcash' : 'BNB Chain',
          expectedReceive: review.estimatedReceived,
          expectedSymbol: 'ZEC',
          estimatedTime: review.estimatedTime,
          totalFee: review.totalFee,
          privacyMode: 'Privacy Mode',
          gasSource,
          requestedBy: 'four.meme',
          requiresMcaSetup: review.requiresMcaSetup ?? 'false',
          ...(review.mcaSetupFeeBnb ? { mcaSetupFeeBnb: review.mcaSetupFeeBnb } : {}),
          ...(review.payerAddress ? { payerAddress: review.payerAddress } : {}),
          expiresAt: review.expiresAt
        })
      )
    } catch (error) {
      await persistStatus(input.scope, input.direction, {
        status: 'failed',
        referenceId: input.params.referenceId,
        requestId: input.requestId
      })
      throw error
    }
    if (!approved) {
      await persistStatus(input.scope, input.direction, {
        status: 'rejected',
        referenceId: input.params.referenceId,
        requestId: input.requestId
      })
      throw new ShieldProviderError(4001, 'The Shield request was rejected.')
    }
    writeFourMemeApproval(sessionKey, Number(review.expiresAt), review.requiresMcaSetup === 'true')
  }
  try {
    await input.verifySite()
  } catch (error) {
    await persistStatus(input.scope, input.direction, {
      status: 'failed',
      referenceId: input.params.referenceId,
      requestId: input.requestId
    })
    throw error
  }
  if (Number(review.expiresAt) <= Date.now()) {
    await persistStatus(input.scope, input.direction, {
      status: 'failed',
      referenceId: input.params.referenceId,
      requestId: input.requestId
    })
    throw new ShieldProviderError(-32602, 'Shield quote has expired.')
  }
  try {
    if (build.mca?.required) {
      throw new ShieldProviderError(-32602, 'MCA account is required.')
    }
    await persistStatus(input.scope, input.direction, {
      status: 'bridging',
      referenceId: input.params.referenceId,
      requestId: input.requestId
    })
    const batch = await readFourMemeBatch(
      input.scope.network,
      input.scope.keyDomainId,
      input.scope.accountId
    )
    const record = batch.records.find(item => item.referenceId === input.params.referenceId)
    if (!record) throw new ShieldProviderError(-32602, 'Shield receiving address is unavailable.')
    const executed = await executeFourMemeBuild({
      build,
      requestId: input.requestId,
      network: input.scope.network,
      keyDomainId: input.scope.keyDomainId,
      accountId: input.scope.accountId,
      accountIndex,
      addressIndex: record.index,
      receivingAddress: receiving.address,
      shieldedAddress: shielded,
      onStatus: async status => {
        await persistStatus(input.scope, input.direction, {
          status,
          referenceId: input.params.referenceId,
          requestId: input.requestId
        })
      }
    })
    const status = executed.transactionHash ? 'confirming' : 'bridging'
    const estimatedOut = fourMemeEstimatedOutRaw(input.direction, review.estimatedReceived)
    let reportRecordId: string | undefined
    if (executed.transactionHash) {
      try {
        let mcaAccountId: string | null = null
        try {
          mcaAccountId = await readFourMemeMcaAccountId(receiving.address)
        } catch {
          mcaAccountId = null
        }
        reportRecordId = await reportFourMemeOmniTrade({
          direction: input.direction,
          amount: input.amount,
          sender: input.direction === 'shield' ? receiving.address : shielded,
          recipient: input.direction === 'shield' ? shielded : receiving.address,
          sourceHash: executed.transactionHash,
          ...(executed.depositAddress ? { depositAddress: executed.depositAddress } : {}),
          ...(estimatedOut ? { estimatedOut } : {}),
          mcaAccountId,
          quoteId: build.quoteId
        })
      } catch {
        // Delivery tracking can retry on the next status poll.
      }
    }
    await persistStatus(input.scope, input.direction, {
      status,
      referenceId: input.params.referenceId,
      requestId: input.requestId,
      amount: input.amount,
      ...(estimatedOut ? { estimatedOut } : {}),
      ...(executed.transactionHash ? { transactionHash: executed.transactionHash } : {}),
      ...(executed.depositAddress ? { depositAddress: executed.depositAddress } : {}),
      ...(reportRecordId ? { reportRecordId } : {})
    })
    return Object.freeze({
      id: `${input.direction}:${input.params.referenceId}:${input.requestId}`,
      status,
      referenceId: input.params.referenceId,
      requestId: input.requestId,
      ...(executed.transactionHash ? { transactionHash: executed.transactionHash } : {})
    })
  } catch (error) {
    if (error instanceof ShieldProviderError) throw error
    const mapped = fourMemeShieldFailure(error)
    const message = mapped instanceof Error ? mapped.message : ''
    // Receiving-address BNB is short and Gas Station cannot fund it. Drop the
    // request record so a retry is not stuck on awaiting-gas.
    if (isGasStationBalanceError(mapped) || isGasStationBalanceError(error)) {
      try {
        await deleteFourMemeStatus(
          input.scope.network,
          input.scope.keyDomainId,
          input.scope.accountId,
          input.direction,
          input.params.referenceId,
          input.requestId
        )
      } catch {
        // Deleting the leftover record must not hide the Gas Station error.
      }
    } else {
      await persistStatus(input.scope, input.direction, {
        status: 'failed',
        referenceId: input.params.referenceId,
        requestId: input.requestId
      })
    }
    await writeFourMemeExecutionDiagnostic({
      stage: 'execute',
      message: message || 'Privacy Mode execution failed.'
    })
    throw mapped
  }
}

export type { FourMemeBuild }
