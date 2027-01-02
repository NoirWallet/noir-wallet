/**
 * How to use a chain in Noir, for the quantum tracker's chain panel: the steps that move ZEC to a
 * Quantum-Safe address, and the user guide's page for every network Noir supports.
 */
import { NOIR_CHAINS, SWAP_CHAINS } from './pq'

export interface GuideLink {
  readonly label: string
  /** Under the docs home page */
  readonly path: string
}

/**
 * Moving ZEC to a Quantum-Safe address. Words between asterisks are the wallet's own
 * (packages/extension, pages/transactions/quantum-safe/ and its i18n messages); the panel sets them bold.
 */
export const ZEC_STEPS: readonly string[] = [
  'Open Noir 2.2.1 or later. Select *Public* for transparent ZEC. Select *Shield* only if you accept that the amount you move will be public.',
  'Hover over ZEC and select *Quantum-safe*. This option appears when you have spendable ZEC.',
  'Enter an amount or select *Max*. In *Public*, select *Upgrade to Quantum-Safe*. In *Shield*, accept the privacy warning and select *Migrate Funds*.',
  'Review the amount, both addresses and the fee. Select *Confirm*. When you see *Funds Migrated*, the transfer is complete.'
]

/** Who the steps do not work for */
export const ZEC_LIMIT =
  'This transfer is available for accounts created or restored with a recovery phrase. Ledger, Keystone and accounts imported with a private key aren’t eligible yet.'

export const ZEC_GUIDES: readonly GuideLink[] = [
  { label: 'Send and receive ZEC', path: 'wallet-guide/send-and-receive/#receive-zec' },
  { label: 'Shield and unshield ZEC', path: 'wallet-guide/shielded-funds/#zcash-shield' },
  { label: 'Check your sync progress', path: 'wallet-guide/install-and-setup/#synchronization' }
]

/** The guide's page for a network in Noir; null for Zcash (above) and for one not in Noir yet */
export function chainGuide(id: string): string | null {
  if (SWAP_CHAINS.includes(id)) return 'wallet-guide/swap/#choose-assets-and-amount'
  if (id === 'zcash' || !NOIR_CHAINS.includes(id)) return null
  if (id === 'near') return 'wallet-guide/send-and-receive/#send-and-receive-near'
  return 'wallet-guide/send-and-receive/#send-and-receive-evm-assets'
}
