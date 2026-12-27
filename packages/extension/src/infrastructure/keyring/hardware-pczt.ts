import {
  zcashDeviceOperations,
  type ZcashDeviceVendor
} from '@/core/keyring/domain/hardware-capabilities'
import { ZEC_DECIMALS } from '@/config/wallet'
import { safeBig } from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { HardwareSignKind } from '@/lib/hardware-tab'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { TimeoutError } from '@/lib/async-utils'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import type { ZcashDeviceAdapter } from '@/infrastructure/keyring/zcash-device-adapter'
import { isTransactionSubmissionUnknown } from '@/core/zcash/transfer-result'
import type { ZcashWalletCore } from '../zcash/wallet-core'

const STAGE_CODES = {
  'parse-wallet': 'HW-PCZT-01',
  'parse-device': 'HW-PCZT-02',
  combine: 'HW-PCZT-03',
  'prove-send': 'HW-PCZT-04',
  prepare: 'HW-PCZT-05',
  record: 'HW-PCZT-06',
  'apply-signatures': 'HW-PCZT-07'
} as const

export type HardwarePcztStage = keyof typeof STAGE_CODES
export function toHardwarePcztError(stage: HardwarePcztStage, error: unknown): Error {
  // Preserve uncertain submission outcomes so callers never offer a second payment.
  if (error instanceof TimeoutError || isTransactionSubmissionUnknown(error)) return error
  if (error instanceof Error && /^\[HW-PCZT-0[1-7]\]/.test(error.message)) return error
  return new Error(`[${STAGE_CODES[stage]}] ${formatHardwareSigningError(error)}`)
}

export type PcztBuildInput = {
  walletId: string
  accountId: string
  kind: HardwareSignKind
  to?: string
  amount?: string
  maxTransfer?: boolean
  memo?: string
  fundingSource?: 'shielded' | 'transparent'
  marginalFeeZats?: number
  feeQuoteId?: string
}

export async function buildHardwarePczt(
  walletCore: Pick<
    ZcashWalletCore,
    | 'pcztCreate'
    | 'pcztShieldCreate'
    | 'estimateMaxTransfer'
    | 'estimateShieldFee'
    | 'estimateTransferFee'
    | 'pcztLedgerPayload'
  >,
  params: PcztBuildInput,
  vendor: ZcashDeviceVendor,
  index: number,
  resolve: (vendor: ZcashDeviceVendor) => ZcashDeviceAdapter | undefined
) {
  const {
    walletId,
    kind,
    to,
    amount,
    maxTransfer,
    memo,
    fundingSource,
    marginalFeeZats,
    feeQuoteId
  } = params
  const unavailable = fundingSource && getFundingSourceUnavailableReason(vendor, fundingSource)
  if (unavailable) throw new Error(unavailable)
  const adapter = resolve(vendor)
  if (!adapter) throw new Error('Unsupported Zcash signing device')
  const { pcztFormat } = zcashDeviceOperations(vendor)
  let effectiveAmount = amount
  if (maxTransfer) {
    if (kind !== 'send' || !to) throw new Error('Maximum transfer requires a recipient')
    const estimate = await walletCore.estimateMaxTransfer(
      to,
      memo,
      marginalFeeZats,
      fundingSource,
      undefined,
      feeQuoteId
    )
    effectiveAmount = formatBaseUnitDecimalAmount(estimate.maxAmountZats, ZEC_DECIMALS)
    if (!safeBig(effectiveAmount).gt(0)) {
      throw new Error('No spendable balance is available for this transaction')
    }
  }
  const pair =
    kind === 'shield'
      ? await walletCore.pcztShieldCreate(marginalFeeZats, feeQuoteId)
      : await walletCore.pcztCreate({
          to: to!,
          amount: effectiveAmount!,
          memo,
          fundingSource,
          marginalFeeZats,
          feeQuoteId,
          signer: pcztFormat
        })
  const feeEstimate = await (kind === 'shield'
    ? walletCore.estimateShieldFee(marginalFeeZats, feeQuoteId)
    : walletCore.estimateTransferFee(
        to!,
        effectiveAmount!,
        memo,
        marginalFeeZats,
        fundingSource,
        undefined,
        feeQuoteId
      ))
  if (!/^[1-9]\d*$/.test(feeEstimate.feeZats)) {
    throw new Error('Could not prepare the transaction. Review it again.')
  }
  const device = await adapter.encodeReview(walletCore, pair, index, walletId)

  return {
    prepared: {
      fullPcztBase64: pair.full,
      vendor,
      ...device.prepared
    },
    review: {
      redacted: pair.redacted,
      feeZats: feeEstimate.feeZats,
      amount: effectiveAmount,
      vendor,
      ...device.review
    }
  }
}

interface HardwarePczt<T> {
  combine(other: T): T
  free(): void
}

export async function proveHardwarePczt<T extends HardwarePczt<T>>(input: {
  readonly readFull: () => T
  readonly readSigned: () => T
  /** Takes ownership of the combined WASM object, including on failure. */
  readonly proveAndSend: (combined: T) => Promise<string>
}): Promise<string> {
  let stage: HardwarePcztStage = 'parse-wallet'
  let full: T | undefined
  let signed: T | undefined
  try {
    full = input.readFull()
    stage = 'parse-device'
    signed = input.readSigned()
    stage = 'combine'
    const combined = full.combine(signed)
    stage = 'prove-send'
    return await input.proveAndSend(combined)
  } catch (error) {
    throw toHardwarePcztError(stage, error)
  } finally {
    signed?.free()
    full?.free()
  }
}
