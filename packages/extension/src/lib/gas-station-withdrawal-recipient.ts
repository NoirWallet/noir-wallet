export type GasStationWithdrawRecipientFamily = 'evm' | 'solana' | 'near'

const EVM_RECIPIENT = /^0x[0-9a-f]{40}$/
const SOLANA_RECIPIENT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const NEAR_RECIPIENT = /^[a-z0-9_.-]{2,64}$/

export function normalizeGasStationWithdrawRecipient(
  family: GasStationWithdrawRecipientFamily,
  recipient: string
): string {
  const trimmed = recipient.trim()
  return family === 'solana' ? trimmed : trimmed.toLowerCase()
}

export function isGasStationWithdrawRecipient(
  family: string,
  recipient: string
): family is GasStationWithdrawRecipientFamily {
  if (family !== 'evm' && family !== 'solana' && family !== 'near') return false
  if (!recipient || recipient.length > 128 || /[\s,]/.test(recipient)) return false
  const normalized = normalizeGasStationWithdrawRecipient(family, recipient)
  if (family === 'solana') return SOLANA_RECIPIENT.test(normalized)
  if (family === 'near') return NEAR_RECIPIENT.test(normalized)
  return EVM_RECIPIENT.test(normalized)
}
