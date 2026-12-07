/** What the dashboard calls each class, category, curve and technology */
import type { Category, Curve, Mitigation, RiskClass, Stance, Tech } from './types'

export interface RiskStyle {
  /** The chart's and the list's short name */
  readonly label: string
  /** The overview's and the chart centre's name */
  readonly title: string
  readonly color: string
  /** One line on what the class means */
  readonly note: string
}

export const RISKS: Readonly<Record<RiskClass, RiskStyle>> = {
  bn254: {
    label: 'BN254',
    title: 'BN254 Exposure',
    color: '#DC4545',
    note: 'Relies on BN254, which has a public security warning.'
  },
  'bls12-381': {
    label: 'BLS12-381',
    title: 'BLS12-381 Exposure',
    color: '#E8B72D',
    note: 'Relies on BLS12-381: a security concern, not a known break.'
  },
  review: {
    label: 'Under Review',
    title: 'Under Review',
    color: '#9299A6',
    note: 'The dependency or the real exposure is not confirmed yet.'
  },
  frozen: {
    label: 'Frozen / Historical',
    title: 'Frozen / Historical',
    color: '#64748B',
    note: 'Frozen funds, or a dependency only in the past.'
  },
  other: {
    label: 'Other Cryptography',
    title: 'Other Cryptography',
    color: '#32A886',
    note: 'Assessed: neither curve found. Other risks may still exist.'
  }
}

export const CATEGORY_LABELS: Readonly<Record<Category, string>> = {
  token: 'Privacy Token',
  pool: 'Shielded Pool',
  defi: 'Privacy DeFi',
  network: 'Privacy Network'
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
  zk: 'Zero-Knowledge Proof',
  'ring-signature': 'Ring Signature',
  tee: 'TEE',
  fhe: 'FHE',
  mpc: 'MPC',
  coinjoin: 'CoinJoin',
  mimblewimble: 'Mimblewimble',
  'stealth-address': 'Stealth Address'
}

export const MITIGATION_LABELS: Readonly<Record<Mitigation, string>> = {
  'no-response': 'No Response',
  investigating: 'Investigating',
  'upgrade-planned': 'Upgrade Planned',
  'upgrade-in-progress': 'Upgrade In Progress',
  'migration-required': 'Migration Required',
  resolved: 'Resolved'
}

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
