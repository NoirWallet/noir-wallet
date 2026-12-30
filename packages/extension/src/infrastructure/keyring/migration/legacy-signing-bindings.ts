import { validateLedgerNearDerivationPath } from '@/core/wallet/ledger-derivation-path'

export function readLegacyNearAccessKey(path: string) {
  return {
    kind: 'hardware',
    vendor: 'ledger',
    derivationPath: validateLedgerNearDerivationPath(path)
  } as const
}

export function readLegacyTransaction(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('ledgerTransaction' in value)
  )
    return value
  const { ledgerTransaction, ...record } = value as Record<string, unknown>
  if ('transaction' in record) throw new Error('Ambiguous stored Solana transaction')
  return { ...record, transaction: ledgerTransaction }
}

export function readLegacyEvmOrder(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const { ledger, ...record } = value as Record<string, unknown>
  if (ledger !== undefined) {
    if (
      !ledger ||
      typeof ledger !== 'object' ||
      Array.isArray(ledger) ||
      record.generationId !== undefined ||
      typeof record.commandId !== 'string' ||
      !record.commandId.startsWith('ledger:') ||
      (record.executionMode ?? 'main') !== 'main' ||
      Object.keys(ledger).sort().join(',') !==
        'chainAccountId,derivationPath,generationId,publicKey,typedDataJson'
    ) {
      throw new Error('Invalid legacy order binding')
    }
    const previous = ledger as Record<string, unknown>
    const generation = previous.generationId
    if (
      typeof generation !== 'string' ||
      !generation ||
      generation.length > 160 ||
      generation.trim() !== generation ||
      /[\u0000-\u001f\u007f-\u009f]/.test(generation)
    )
      throw new Error('Swap generation is invalid')
    record.generationId = generation
  }
  return record
}
