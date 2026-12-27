import type { ZcashDeviceVendor } from '@/core/keyring/domain/hardware-capabilities'
import type { PreparedHardwareSignRequest } from '@/lib/hardware-tab'
import { parseLedgerPcztSignatures } from '@/lib/ledger/signature'
import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'

export type PcztCredential = { deviceModel?: string; ledgerSigningTransport?: 'usb' | 'bluetooth' }

type PcztSignatureResolver = (
  core: Pick<ZcashWalletCore, 'pcztApplyLedgerSignatures'>
) => Promise<string>

type PcztSubmission =
  | { readonly type: 'SUBMIT_HARDWARE_PCZT'; readonly signedPcztBase64: string }
  | { readonly type: 'SUBMIT_LEDGER_SIGNATURES'; readonly signatures: unknown }

export interface ZcashDeviceAdapter {
  encodeReview(
    core: Pick<ZcashWalletCore, 'pcztLedgerPayload'>,
    pair: { redacted: string; ledgerDisplayAddress?: string },
    index: number,
    walletId: string
  ): Promise<{
    prepared: Pick<PreparedHardwareSignRequest, 'redactedPcztBase64'>
    review: {
      ledgerPayload?: Awaited<ReturnType<ZcashWalletCore['pcztLedgerPayload']>>
      ledgerDisplayAddress?: string
      ledgerDeviceModel?: string
      ledgerSigningTransport?: 'usb' | 'bluetooth'
    }
  }>
  bindSubmission(
    message: PcztSubmission,
    prepared: PreparedHardwareSignRequest
  ): ((derivationIndex: number) => PcztSignatureResolver) | undefined
}

export function ledgerPcztAdapter(
  readCredential: (walletId: string) => Promise<PcztCredential>
): ZcashDeviceAdapter {
  return {
    async encodeReview(core, pair, index, walletId) {
      const credential = await readCredential(walletId)
      const ledgerPayload = await core.pcztLedgerPayload(pair.redacted, index)
      return {
        prepared: { redactedPcztBase64: pair.redacted },
        review: {
          ledgerPayload,
          ...(pair.ledgerDisplayAddress === undefined
            ? {}
            : { ledgerDisplayAddress: pair.ledgerDisplayAddress }),
          ...(credential?.deviceModel ? { ledgerDeviceModel: credential.deviceModel } : {}),
          ...(credential?.ledgerSigningTransport
            ? { ledgerSigningTransport: credential.ledgerSigningTransport }
            : {})
        }
      }
    },
    bindSubmission(message, { redactedPcztBase64 }) {
      if (message.type !== 'SUBMIT_LEDGER_SIGNATURES' || !redactedPcztBase64) return
      return derivationIndex => {
        const signatures = parseLedgerPcztSignatures(message.signatures)
        return core =>
          core.pcztApplyLedgerSignatures(redactedPcztBase64, derivationIndex, signatures)
      }
    }
  }
}

export const signedPcztAdapter: ZcashDeviceAdapter = {
  async encodeReview() {
    return { prepared: {}, review: {} }
  },
  bindSubmission(message) {
    if (message.type === 'SUBMIT_HARDWARE_PCZT') return () => async () => message.signedPcztBase64
  }
}

export function bindHardwarePcztSubmission(
  message: PcztSubmission,
  prepared: PreparedHardwareSignRequest | null,
  resolve: (vendor: ZcashDeviceVendor) => ZcashDeviceAdapter | undefined
) {
  const vendor = prepared?.vendor ?? 'keystone'
  const prepareSignature = prepared && resolve(vendor)?.bindSubmission(message, prepared)
  if (!prepared || !prepareSignature)
    return {
      retryable: !prepared || message.type !== 'SUBMIT_HARDWARE_PCZT',
      error: new Error('Hardware signing request expired or does not match this transaction.')
    }
  return { retryable: false, prepared, vendor, prepareSignature }
}
