import type {
  LedgerEvmSigningRequest,
  LedgerEvmSigningResponse,
  LedgerNearSigningRequest,
  LedgerNearSigningResponse,
  LedgerPendingSigning,
  LedgerSolanaSigningRequest,
  LedgerSolanaSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import type { LedgerSigningBridge } from '@/infrastructure/keyring/multichain/ledger-signing-bridge'

export interface LedgerSigningBinding {
  readonly scope: LedgerPendingSigning['scope']
  readonly payloadFingerprint: LedgerPendingSigning['payloadFingerprint']
  readonly expiresAt: number
  readonly origin?: string
  readonly purpose?: LedgerPendingSigning['purpose']
  readonly summary: LedgerPendingSigning['summary']
  readonly validate: () => Promise<void>
  readonly signal?: AbortSignal
}

type KeystoneEvmRequest<Kind extends 'personal-sign' | 'transaction'> = Omit<
  Extract<LedgerEvmSigningRequest, { kind: Kind }>,
  'expectedAddress'
> & {
  readonly address: string
  readonly masterFingerprintHex: string
}

export interface LedgerSigningPorts {
  readonly nearLedger: LedgerSigningBridge<LedgerNearSigningRequest, LedgerNearSigningResponse>
  readonly solanaLedger: LedgerSigningBridge<
    LedgerSolanaSigningRequest,
    LedgerSolanaSigningResponse
  >
  requestLedgerSignature(
    request: LedgerEvmSigningRequest,
    binding: LedgerSigningBinding
  ): Promise<LedgerEvmSigningResponse>
  requestKeystoneEvmPersonalSignature(
    request: KeystoneEvmRequest<'personal-sign'>,
    binding: LedgerSigningBinding
  ): Promise<LedgerEvmSigningResponse>
  requestKeystoneEvmTransactionSignature(
    request: KeystoneEvmRequest<'transaction'>,
    binding: LedgerSigningBinding
  ): Promise<LedgerEvmSigningResponse>
}
