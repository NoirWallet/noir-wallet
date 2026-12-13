/** What the dashboard calls each class, category, curve and technology */
import type { Category, Curve, Mitigation, RiskClass, Stance, Tech } from './types'

export interface RiskStyle {
  /** The class table's and the list's short name */
  readonly label: string
  readonly color: string
  /** One line on what the class means, shown under the list's class tabs and on hover */
  readonly note: string
}

export const RISKS: Readonly<Record<RiskClass, RiskStyle>> = {
  bn254: {
    label: 'BN254',
    color: '#DC4545',
    note: 'Funds rest on BN254 proofs, which the Ethereum Foundation now treats as insecure.'
  },
  'bls12-381': {
    label: 'BLS12-381',
    color: '#E8B72D',
    note: 'Funds rest on BLS12-381 proofs: a security concern, not a known break.'
  },
  review: {
    label: 'Under review',
    color: '#8FA3BF',
    note: 'A curve dependency is suspected, but how much is exposed is not confirmed yet.'
  },
  frozen: {
    label: 'Frozen or historical',
    color: '#5C5F66',
    note: 'Funds are frozen, or the dependency was only in the past.'
  },
  other: {
    label: 'Other cryptography',
    color: '#2E3034',
    note: 'Checked: neither BN254 nor BLS12-381 secures the funds. Other risks may still exist.'
  }
}

export const CATEGORY_LABELS: Readonly<Record<Category, string>> = {
  token: 'Privacy token',
  pool: 'Shielded pool',
  defi: 'Privacy DeFi',
  network: 'Privacy network'
}

export const CURVE_LABELS: Readonly<Record<Curve, string>> = {
  bn254: 'BN254 / BN128',
  'bls12-381': 'BLS12-381',
  'bls12-377': 'BLS12-377',
  'pallas-vesta': 'Pallas / Vesta',
  ed25519: 'Edwards25519',
  secp256k1: 'secp256k1',
  other: 'Other',
  unknown: 'Unknown'
}

export const TECH_LABELS: Readonly<Record<Tech, string>> = {
  zk: 'Zero-knowledge proof',
  'ring-signature': 'Ring signature',
  tee: 'TEE',
  fhe: 'FHE',
  mpc: 'MPC',
  coinjoin: 'CoinJoin',
  mimblewimble: 'Mimblewimble',
  'stealth-address': 'Stealth address'
}

export interface MitigationStyle {
  readonly label: string
  readonly color: string
  /** One line on what the status means, shown on hover */
  readonly note: string
}

export const MITIGATIONS_SHOWN: Readonly<Record<Mitigation, MitigationStyle>> = {
  'migration-required': {
    label: 'Migration required',
    color: '#DC4545',
    note: 'Cannot be upgraded or is closing: users have to withdraw.'
  },
  'no-response': {
    label: 'No response',
    color: '#7A7F88',
    note: 'Relies on the curve and the team has said nothing in public.'
  },
  investigating: {
    label: 'Investigating',
    color: '#FFA100',
    note: 'The team has spoken; nothing else stops a forged proof yet.'
  },
  'upgrade-planned': {
    label: 'Upgrade planned',
    color: '#E8B72D',
    note: 'An upgrade path is named, without code or a date.'
  },
  'upgrade-in-progress': {
    label: 'Upgrade in progress',
    color: '#4DA3FF',
    note: 'The replacement is being built or rolled out.'
  },
  'partially-mitigated': {
    label: 'Partially mitigated',
    color: '#7CD4B0',
    note: 'A second check stops a forged proof from moving funds on its own.'
  },
  resolved: {
    label: 'Resolved',
    color: '#32A886',
    note: 'No longer relies on the curve for fund safety.'
  }
}

export const MITIGATION_LABELS: Readonly<Record<Mitigation, string>> = Object.fromEntries(
  Object.entries(MITIGATIONS_SHOWN).map(([key, style]) => [key, style.label])
) as Record<Mitigation, string>

export const STANCE_LABELS: Readonly<Record<Stance, string>> = {
  affected: 'Affected',
  'not-affected': 'Not affected',
  investigating: 'Investigating',
  'mitigation-planned': 'Mitigation planned',
  other: 'Statement'
}

export const UPGRADE_LABELS = {
  yes: 'Yes',
  no: 'No',
  partial: 'Partly',
  unknown: 'Unknown'
} as const
