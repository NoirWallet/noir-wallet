import { ShieldProviderError } from '@/core/dapp/shield-provider'
import {
  createFourMemeBscRpc,
  fourMemeTokenAmountRaw,
  readFourMemeNativeBalance,
  readFourMemeZecBalance
} from '@/services/dapp/four-meme/bsc'
import { executeFourMemeMcaFunding } from './mca'
import { signFourMemeReceivingPayload } from './keyring'
import { resolveFourMemePayerAccount } from './payer'
import { FOUR_MEME_BSC_ZEC_DECIMALS } from '@/core/dapp/four-meme/origin'
import { fourMemeApprovalSessionKey, hasFourMemeApproval, writeFourMemeApproval } from './session'
import {
  getFourMemeReceivingAddress,
  parseReview,
  persistStatus,
  readShieldedAddress,
  requireMainnet,
  requireOrigin,
  requireSoftwareAccount
} from './shield'
import { readFourMemeBatch, readFourMemeMcaFundingReceipt } from './store'
import type { FourMemeParams, FourMemeScope } from '@/core/dapp/four-meme/params'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

function formatBnb(raw: bigint): string {
  const padded = raw.toString().padStart(19, '0')
  const whole = padded.slice(0, -18)
  const fraction = padded.slice(-18).replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}

function decimalBnbToWei(amount: string): bigint {
  if (!/^\d+(?:\.\d+)?$/.test(amount)) return 0n
  const [whole, fraction = ''] = amount.split('.')
  const fractionRaw = (fraction + '0'.repeat(18)).slice(0, 18)
  return BigInt(whole || '0') * 10n ** 18n + BigInt(fractionRaw || '0')
}

async function requireApprovedFourMemeSession(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
}): Promise<{
  accountIndex: number
  addressIndex: number
  receivingAddress: string
  shieldedAddress: string
  sessionKey: string
}> {
  requireMainnet()
  requireOrigin(input.origin)
  const accountIndex = await requireSoftwareAccount(input.scope)
  const receiving = await getFourMemeReceivingAddress({
    origin: input.origin,
    scope: input.scope,
    fourMeme: input.params
  })
  const shieldedAddress = await readShieldedAddress(input.scope)
  const from = input.direction === 'shield' ? receiving.address : shieldedAddress
  const to = input.direction === 'shield' ? shieldedAddress : receiving.address
  const sessionKey = fourMemeApprovalSessionKey({
    origin: input.origin,
    scope: input.scope,
    direction: input.direction,
    referenceId: input.params.referenceId,
    amount: input.amount,
    from,
    to
  })
  if (!hasFourMemeApproval(sessionKey)) {
    throw new ShieldProviderError(4100, 'Shield approval is required.')
  }
  const batch = await readFourMemeBatch(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId
  )
  const record = batch.records.find(item => item.referenceId === input.params.referenceId)
  if (!record) throw new ShieldProviderError(-32602, 'Shield receiving address is unavailable.')
  return {
    accountIndex,
    addressIndex: record.index,
    receivingAddress: receiving.address,
    shieldedAddress,
    sessionKey
  }
}

export async function approveFourMemeShield(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
  readonly quoteId?: string
  readonly review: unknown
  readonly requestApproval?: (
    action: 'shieldReceive' | 'shieldTransfer',
    summary: Readonly<Record<string, string>>
  ) => Promise<boolean>
  readonly verifySite: () => Promise<void>
}): Promise<{ approved: true }> {
  requireMainnet()
  requireOrigin(input.origin)
  await requireSoftwareAccount(input.scope)
  const receiving = await getFourMemeReceivingAddress({
    origin: input.origin,
    scope: input.scope,
    fourMeme: input.params
  })
  const shielded = await readShieldedAddress(input.scope)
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
        referenceId: input.params.referenceId
      })
      throw new ShieldProviderError(-32602, 'Shield amount exceeds the receiving address balance.')
    }
  }
  const payer = await resolveFourMemePayerAccount(input.scope)
  if (review.requiresMcaSetup === 'true') {
    if (!review.mcaSetupFeeBnb) {
      throw new ShieldProviderError(-32602, 'MCA setup fee is unavailable.')
    }
    const payerBalance = await readFourMemeNativeBalance(rpc, payer.address)
    const feeWei = decimalBnbToWei(review.mcaSetupFeeBnb)
    if (payerBalance < feeWei) {
      throw new ShieldProviderError(-32602, 'Main account BNB balance is too low for MCA setup.')
    }
  }
  const from = input.direction === 'shield' ? receiving.address : shielded
  const to = input.direction === 'shield' ? shielded : receiving.address
  const sessionKey = fourMemeApprovalSessionKey({
    origin: input.origin,
    scope: input.scope,
    direction: input.direction,
    referenceId: input.params.referenceId,
    amount: input.amount,
    from,
    to
  })
  if (!hasFourMemeApproval(sessionKey)) {
    await persistStatus(input.scope, input.direction, {
      status: 'awaiting-approval',
      referenceId: input.params.referenceId
    })
    if (!input.requestApproval) {
      throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
    }
    const approved = await input.requestApproval(
      input.direction === 'shield' ? 'shieldReceive' : 'shieldTransfer',
      Object.freeze({
        layer: 'four-meme',
        purpose: 'mca-setup',
        amount: input.amount,
        symbol: 'ZEC',
        chainName: 'BNB Chain',
        sourceAddress: receiving.address,
        destinationAddress: receiving.address,
        receivingAddress: receiving.address,
        destinationChainName: 'BNB Chain',
        expectedReceive: review.estimatedReceived,
        expectedSymbol: 'ZEC',
        estimatedTime: review.estimatedTime,
        totalFee: review.totalFee,
        privacyMode: 'Privacy Mode',
        gasSource: 'Main account BNB',
        requestedBy: 'four.meme',
        requiresMcaSetup: 'true',
        mcaSetupFeeBnb: review.mcaSetupFeeBnb ?? '',
        payerAddress: review.payerAddress ?? payer.address,
        expiresAt: review.expiresAt
      })
    )
    if (!approved) {
      await persistStatus(input.scope, input.direction, {
        status: 'rejected',
        referenceId: input.params.referenceId
      })
      throw new ShieldProviderError(4001, 'The Shield request was rejected.')
    }
    writeFourMemeApproval(sessionKey, Number(review.expiresAt), true)
  }
  await input.verifySite()
  return Object.freeze({ approved: true as const })
}

export async function signFourMemeMessage(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
  readonly message: string
}): Promise<{ signature: string }> {
  const approved = await requireApprovedFourMemeSession(input)
  const signed = await signFourMemeReceivingPayload({
    keyDomainId: input.scope.keyDomainId,
    accountIndex: approved.accountIndex,
    addressIndex: approved.addressIndex,
    kind: 'message',
    message: input.message
  })
  if (!signed.signature) {
    throw new ShieldProviderError(-32603, 'Four.meme signing failed')
  }
  return Object.freeze({ signature: signed.signature })
}

export async function getFourMemeMcaFunding(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly params: FourMemeParams
}): Promise<{ transactionHash: string; depositAddress?: string } | null> {
  requireMainnet()
  requireOrigin(input.origin)
  await requireSoftwareAccount(input.scope)
  const receipt = await readFourMemeMcaFundingReceipt(
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.direction,
    input.params.referenceId
  )
  if (!receipt) return null
  if (receipt.depositAddress) {
    return Object.freeze({
      transactionHash: receipt.transactionHash,
      depositAddress: receipt.depositAddress
    })
  }
  const rpc = createFourMemeBscRpc()
  const transaction = await rpc.requestDAppRead('eth_getTransactionByHash', [
    receipt.transactionHash
  ])
  const to =
    transaction && typeof transaction === 'object'
      ? (transaction as { to?: unknown }).to
      : undefined
  return Object.freeze({
    transactionHash: receipt.transactionHash,
    ...(typeof to === 'string' && /^0x[0-9a-fA-F]{40}$/.test(to) ? { depositAddress: to } : {})
  })
}

export async function getFourMemePayer(input: {
  readonly origin: string
  readonly scope: FourMemeScope
}): Promise<{ address: string; bnbBalance: string; bnbBalanceRaw: string }> {
  requireMainnet()
  requireOrigin(input.origin)
  await requireSoftwareAccount(input.scope)
  const payer = await resolveFourMemePayerAccount(input.scope)
  const rpc = createFourMemeBscRpc()
  const raw = await readFourMemeNativeBalance(rpc, payer.address)
  return Object.freeze({
    address: payer.address,
    bnbBalance: formatBnb(raw),
    bnbBalanceRaw: raw.toString()
  })
}

export async function executeApprovedFourMemeMcaFunding(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
  readonly nativeTransfer: { to: string; value: string; from: string }
}): Promise<{ transactionHash: string }> {
  await requireApprovedFourMemeSession(input)
  await persistStatus(input.scope, input.direction, {
    status: 'setting-up-account',
    referenceId: input.params.referenceId
  })
  try {
    const payer = await resolveFourMemePayerAccount(input.scope)
    const rpc = createFourMemeBscRpc()
    await rpc.assertExpectedChain()
    return await executeFourMemeMcaFunding({
      rpc,
      network: input.scope.network,
      keyDomainId: input.scope.keyDomainId,
      accountId: input.scope.accountId,
      addressIndex: payer.addressIndex,
      payerAddress: payer.address,
      direction: input.direction,
      referenceId: input.params.referenceId,
      nativeTransfer: input.nativeTransfer
    })
  } catch (error) {
    if (error instanceof ShieldProviderError) throw error
    await persistStatus(input.scope, input.direction, {
      status: 'failed',
      referenceId: input.params.referenceId
    })
    throw error
  }
}

export async function setFourMemeSetupStatus(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
}): Promise<{ status: 'setting-up-account' }> {
  await requireApprovedFourMemeSession(input)
  await persistStatus(input.scope, input.direction, {
    status: 'setting-up-account',
    referenceId: input.params.referenceId
  })
  return Object.freeze({ status: 'setting-up-account' as const })
}
