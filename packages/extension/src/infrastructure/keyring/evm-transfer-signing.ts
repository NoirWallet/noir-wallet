import type { EvmTransferExecutionMode } from '@/core/chains/evm/transfer-execution-mode'
export type { EvmTransferExecutionMode } from '@/core/chains/evm/transfer-execution-mode'
import type { ActiveEvmPortfolioContext, PeaEvmExecutionAccount } from '@/infrastructure/chains/evm'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { resolveIdentity } from '@/infrastructure/chains/evm/evm-account-identity'
import {
  assertEvmDeviceUnchanged,
  parsePendingDeviceBinding,
  type EvmDeviceBinding,
  type EvmDeviceTransaction,
  resolveEvmDeviceIdentity,
  selectEvmDevice
} from '@/infrastructure/keyring/evm-device-adapter'
import type {
  AwaitingExternalSignatureEvmTransfer,
  EvmExternalSignerBinding
} from '@/infrastructure/chains/evm/evm-pending-transfer-store'
import { serializePreparedEvmUnsignedTransaction } from '@/infrastructure/chains/evm/evm-signed-transaction'
import type { PreparedEvmTransfer } from '@/infrastructure/chains/evm/evm-transaction-builder'

import { bytesToBase64, hexToBytes } from '@/lib/bytes'
import { keccak256, toBytes } from 'viem'
import { assertExactKeys } from '@/core/keyring/domain/signing-summary-validation'

type TransactionSigner = Omit<EvmDeviceBinding, 'publicKey'> & { readonly mode?: 'private' }
export type ResolveTransactionSigner = (
  mode: EvmTransferExecutionMode
) => Promise<TransactionSigner>
export type ExternalTransactionView = EvmDeviceTransaction

function bindingId(signer: TransactionSigner) {
  return keccak256(
    toBytes(
      JSON.stringify([
        signer.vendor,
        signer.address,
        signer.derivationPath,
        signer.masterFingerprintHex ?? null,
        signer.mode ?? 'main'
      ])
    )
  )
}

export function parseSignerReference(record: Record<string, unknown>) {
  if (!('bindingId' in record)) return parsePendingDeviceBinding(record)
  assertExactKeys(
    record,
    ['address', 'requestId', 'bindingId'],
    ['mode'],
    'Pending EVM external signer'
  )
  if (
    typeof record.address !== 'string' ||
    !/^0x[0-9a-f]{40}$/.test(record.address) ||
    typeof record.bindingId !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(record.bindingId) ||
    (record.mode !== undefined && record.mode !== 'private')
  )
    throw new Error('Invalid pending EVM external signer')
  return { address: record.address, bindingId: record.bindingId }
}

export function encodeSigningPayload(
  prepared: PreparedEvmTransfer,
  signer: EvmExternalSignerBinding
) {
  const unsigned = serializePreparedEvmUnsignedTransaction(prepared)
  if (signer.bindingId) return bytesToBase64(hexToBytes(unsigned))
  return selectEvmDevice(parsePendingDeviceBinding({ ...signer })).encodeTransaction(
    unsigned,
    Number(prepared.transaction.chainId),
    signer.requestId
  )
}

export async function validateSigningAccount(
  input: { authorize?: () => Promise<void>; resolveExternalSigner?: ResolveTransactionSigner },
  signer: EvmExternalSignerBinding | undefined | null,
  sender?: string
) {
  await input.authorize?.()
  if (!input.resolveExternalSigner) {
    if (signer?.bindingId || signer?.mode === 'private')
      throw new Error('Hardware EVM signer is unavailable')
    return signer ? parsePendingDeviceBinding({ ...signer }) : undefined
  }
  const active = await input.resolveExternalSigner(signer?.mode ?? 'main')
  if (signer?.bindingId) {
    if (
      signer.bindingId !== bindingId(active) ||
      signer.address !== active.address ||
      signer.mode !== active.mode
    )
      throw new Error('Hardware signing account changed')
  } else if (signer) assertEvmDeviceUnchanged(parsePendingDeviceBinding({ ...signer }), active)
  else if (active.address.toLowerCase() !== sender?.toLowerCase())
    throw new Error('Hardware EVM signer changed after review')
  return active
}

export function transactionInteraction(
  pending: AwaitingExternalSignatureEvmTransfer,
  signer: TransactionSigner | undefined
) {
  if (!signer) throw new Error('Hardware EVM signer is unavailable')
  const codec = selectEvmDevice(signer)
  const {
    prepared,
    externalSigner: { requestId }
  } = pending
  const unsigned = serializePreparedEvmUnsignedTransaction(prepared)
  const chainId = Number(prepared.transaction.chainId)
  return {
    view: () => ({
      request: {
        encoding: 'base64' as const,
        value: codec.encodeTransaction(unsigned, chainId, requestId)
      },
      ...codec.transactionView(unsigned)
    }),
    decode: (response: string) =>
      codec.decodeTransaction(
        response,
        requestId,
        prepared.transaction.type === 'legacy' ? chainId : undefined
      ),
    sign: (request: (identity: EvmDeviceBinding, unsignedHex: string) => Promise<string>) =>
      request(signer, unsigned)
  }
}

export interface EvmSigningSources {
  readonly resolveExternalSigner: (
    chainAccount: ActiveEvmPortfolioContext['chainAccount'],
    mode?: EvmTransferExecutionMode
  ) => Promise<EvmDeviceBinding>
  readonly resolvePrivateExecutionAccount?: (
    context: ActiveEvmPortfolioContext,
    addressIndex: number
  ) => Promise<PeaEvmExecutionAccount>
}

export function createEvmTransferSigning(sources: EvmSigningSources) {
  async function resolveTransactionExternalSigner(
    context: ActiveEvmPortfolioContext,
    mode: EvmTransferExecutionMode = 'main'
  ) {
    const signer = await resolveEvmDeviceIdentity(context, mode, sources.resolveExternalSigner)
    return {
      ...(mode === 'private' && { mode }),
      vendor: signer.vendor,
      derivationPath: signer.derivationPath,
      ...(signer.masterFingerprintHex === undefined
        ? {}
        : { masterFingerprintHex: signer.masterFingerprintHex }),
      address: signer.address.toLowerCase()
    }
  }

  async function transferSelection(
    context: ActiveEvmPortfolioContext,
    mode: EvmTransferExecutionMode,
    executionAccount?: PeaEvmExecutionAccount
  ) {
    if (context.keyDomainSource.kind !== 'hardware') {
      let selected = executionAccount
      const identity = await resolveIdentity(context, mode, {
        resolvePrivateExecutionAddress: async (_, addressIndex) => {
          const account = await sources.resolvePrivateExecutionAccount?.(context, addressIndex)
          if (!account) return null
          if (account.kind !== 'pea' || account.addressIndex !== addressIndex) {
            throw new Error('Private EVM signer does not match the selected account')
          }
          selected = account
          return account.address
        }
      })
      if (!identity) throw new Error('Confidential address is unavailable for this wallet')
      return { signingMode: 'internal' as const, ...(selected && { executionAccount: selected }) }
    }
    const { chainAccount, keyDomainSource } = context
    if (!keyDomainSource.capabilities.includes('evm')) throw new Error('EVM signing is unavailable')
    const selectedMode = executionAccount ? 'private' : mode
    const externalSigner = await resolveTransactionExternalSigner(context, selectedMode)
    const addressIndex = parseEvmAccountBinding(
      chainAccount,
      chainAccount.scope.chainId
    ).addressIndex
    if (
      executionAccount &&
      (executionAccount.kind !== 'pea' ||
        executionAccount.address.toLowerCase() !== externalSigner.address ||
        executionAccount.addressIndex !== addressIndex)
    )
      throw new Error('Hardware EVM signer does not match the bound account')
    return {
      signingMode: 'external',
      externalSigner: {
        address: externalSigner.address,
        bindingId: bindingId(externalSigner),
        ...(selectedMode === 'private' && { mode: selectedMode })
      },
      ...(selectedMode === 'private' && {
        executionAccount: {
          kind: 'pea' as const,
          address: externalSigner.address,
          addressIndex
        }
      })
    } as const
  }

  function guard(context: ActiveEvmPortfolioContext) {
    if (context.keyDomainSource.kind !== 'hardware') return {}
    if (!context.keyDomainSource.capabilities.includes('evm'))
      throw new Error('The active Wallet is not an EVM-capable hardware Wallet')
    return {
      resolveExternalSigner: (mode: EvmTransferExecutionMode) =>
        resolveTransactionExternalSigner(context, mode)
    }
  }
  return { select: transferSelection, guard }
}
