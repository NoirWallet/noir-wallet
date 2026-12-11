/** Hardware provisioning messages parsed by the trusted extension schema before the handler runs. */
export const HARDWARE_PROVISIONING_MESSAGE_TYPES = [
  'hardware/provisioning|keystone|',
  'hardware/provisioning|ledger|'
] as const

export type HardwareProvisioningMessageType = (typeof HARDWARE_PROVISIONING_MESSAGE_TYPES)[number]

/** Ledger signing messages dispatched on the dedicated ledger signing channel. */
export const LEDGER_SIGNING_MESSAGE_TYPES = [
  'hardware/ledger-sign|get|',
  'hardware/ledger-sign|submit|',
  'hardware/ledger-sign|cancel|',
  'hardware/ledger-connect|credential|',
  'hardware/vendor|transfer|'
] as const

export type LedgerSigningMessageType = (typeof LEDGER_SIGNING_MESSAGE_TYPES)[number]

/** Hardware PCZT messages parsed by the trusted extension schema before the handler runs. */
export const PCZT_SIGNING_MESSAGE_TYPES = [
  'hardware/pczt|build|',
  'hardware/pczt|submit|',
  'hardware/pczt|ledger-signatures|'
] as const

export type PcztSigningMessageType = (typeof PCZT_SIGNING_MESSAGE_TYPES)[number]
