import {
  zcashDeviceOperations,
  type ZcashDeviceVendor
} from '@/core/keyring/domain/hardware-capabilities'
import type { PreparedHardwareSignRequest } from '@/lib/hardware-tab'
import { parseLedgerPcztSignatures } from '@/lib/ledger/signature'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'

export type PcztCredential = { deviceModel?: string; ledgerSigningTransport?: 'usb' | 'bluetooth' }

export async function encodePcztReview(
  vendor: ZcashDeviceVendor,
  core: Pick<ZcashWalletCore, 'pcztLedgerPayload'>,
  pair: { redacted: string; ledgerDisplayAddress?: string },
  index: number,
  readCredential: () => Promise<PcztCredential>
) {
  if (zcashDeviceOperations(vendor).pcztFormat !== 'ledger') return { prepared: {}, review: {} }
  const credential = await readCredential()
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
}

type PcztSignatureResolver = (
  core: Pick<ZcashWalletCore, 'pcztApplyLedgerSignatures'>
) => Promise<string>

export function bindHardwarePcztSubmission(
  message:
    | { readonly type: 'SUBMIT_HARDWARE_PCZT'; readonly signedPcztBase64: string }
    | { readonly type: 'SUBMIT_LEDGER_SIGNATURES'; readonly signatures: unknown },
  prepared: PreparedHardwareSignRequest | null
) {
  if (message.type === 'SUBMIT_LEDGER_SIGNATURES') {
    if (
      !prepared?.vendor ||
      zcashDeviceOperations(prepared.vendor).pcztFormat !== 'ledger' ||
      !prepared.redactedPcztBase64
    ) {
      return {
        retryable: true,
        error: new Error('Ledger signing request expired or does not match this transaction.')
      }
    }
    const { redactedPcztBase64 } = prepared
    return {
      retryable: false,
      prepared,
      vendor: prepared.vendor,
      prepareSignature(derivationIndex: number): PcztSignatureResolver {
        const signatures = parseLedgerPcztSignatures(message.signatures)
        return core =>
          core.pcztApplyLedgerSignatures(redactedPcztBase64, derivationIndex, signatures)
      }
    }
  }
  if (!prepared) {
    return {
      retryable: true,
      error: new Error('Hardware signing request expired or does not match this transaction.')
    }
  }
  const vendor = prepared.vendor ?? 'keystone'
  if (zcashDeviceOperations(vendor).pcztFormat !== 'keystone') {
    return { retryable: false, error: new Error('This request requires Ledger signing') }
  }
  return {
    retryable: false,
    prepared,
    vendor,
    prepareSignature(): PcztSignatureResolver {
      return async () => message.signedPcztBase64
    }
  }
}
