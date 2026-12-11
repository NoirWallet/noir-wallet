/** Credential messages parsed by the trusted extension schema before the handler runs. */
export const CREDENTIAL_MESSAGE_TYPES = [
  'credentials/password|change|',
  'credentials/software|add-mnemonic|',
  'credentials/software|primary-mnemonic|',
  'credentials/software|provision-primary|',
  'credentials/software|add|',
  'credentials/software|preview|',
  'credentials/private-key|preview|',
  'credentials/private-key|import|',
  'credentials/private-key|export|',
  'credentials/reveal|viewing-key|',
  'credentials/reveal|seed-phrase|',
  'credentials/backup|word-indices|',
  'credentials/backup|confirm|'
] as const

export type CredentialMessageType = (typeof CREDENTIAL_MESSAGE_TYPES)[number]
