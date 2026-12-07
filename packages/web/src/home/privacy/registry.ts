/**
 * Every privacy asset, pool, protocol and network the dashboard tracks, with its classification.
 * This file is the dashboard's record of risk judgments: change it through a reviewed pull request,
 * cite a source for every judgment, and update lastVerified when a row is checked again. A risk
 * class changes only once an upgrade is live and verified; a plan goes in `mitigation`.
 */
import type { Entry } from './types'

const EF_WARNING = {
  label: 'Ethereum Foundation: BN254 security warning',
  url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
}
const ZECSTATS = { label: 'ZecStats: Zcash shielded pools', url: 'https://zecstats.org/shielded' }
const ZCASH_SPEC = {
  label: 'Zcash protocol specification',
  url: 'https://zips.z.cash/protocol/protocol.pdf'
}
const PRIVACY_POOLS_POSTS = [
  { url: 'https://x.com/0xprivacypools/status/2129629164882006054', stance: 'affected' },
  { url: 'https://x.com/0xprivacypools/status/2129629170187575508', stance: 'mitigation-planned' }
] as const

export const REGISTRY: readonly Entry[] = [
  {
    id: 'zcash-ironwood',
    name: 'Zcash — Ironwood',
    symbol: 'ZEC',
    pool: 'Ironwood pool (NU6.3)',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote: 'New proving systems arrive as new pools, through network upgrades.',
    status: 'live',
    why: 'Ironwood runs the Orchard protocol: Halo 2 proofs on the Pallas and Vesta curves, with no trusted setup and neither BN254 nor BLS12-381.',
    mitigation: null,
    valuation: { method: 'zecstats', pool: 'ironwood' },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [
      { label: 'ZIP 326: NU6.3 consequences for wallets', url: 'https://zips.z.cash/zip-0326' },
      { label: 'The Halo 2 book', url: 'https://zcash.github.io/halo2/' },
      ZECSTATS
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'zcash-orchard',
    name: 'Zcash — Orchard',
    symbol: 'ZEC',
    pool: 'Orchard pool (sealed by NU6.3)',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote: 'Since NU6.3 its balance can only move to Ironwood.',
    status: 'live',
    why: 'Orchard proves spends with Halo 2 on the Pallas and Vesta curves, with no trusted setup and neither BN254 nor BLS12-381.',
    mitigation: null,
    valuation: { method: 'zecstats', pool: 'orchard' },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [{ label: 'The Orchard book', url: 'https://zcash.github.io/orchard/' }, ZECSTATS],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'zcash-sapling',
    name: 'Zcash — Sapling',
    symbol: 'ZEC',
    pool: 'Sapling pool',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-381'],
    risk: 'bls12-381',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'partial',
    upgradeNote: 'Holders can move funds to a newer pool; the Sapling circuit itself is fixed.',
    status: 'live',
    why: 'Sapling spends and outputs are proven with Groth16 over BLS12-381, with keys on its embedded Jubjub curve.',
    mitigation: 'no-response',
    valuation: { method: 'zecstats', pool: 'sapling' },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [
      ZCASH_SPEC,
      { label: 'Zcash: the Sapling upgrade', url: 'https://z.cash/upgrade/sapling/' },
      ZECSTATS
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'zcash-sprout',
    name: 'Zcash — Sprout',
    symbol: 'ZEC',
    pool: 'Sprout pool (legacy)',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'BCTV14, later Groth16',
    curves: ['bn254', 'bls12-381'],
    risk: 'frozen',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote: 'Since Canopy no new value can enter Sprout; funds can only leave it.',
    status: 'sunset',
    why: 'Sprout was proven with BCTV14 on BN254 until Sapling moved its proofs to Groth16 on BLS12-381; it has taken no new funds since Canopy.',
    mitigation: null,
    valuation: { method: 'zecstats', pool: 'sprout' },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [
      ZCASH_SPEC,
      {
        label: 'ZIP 211: no new value in the Sprout pool',
        url: 'https://zips.z.cash/zip-0211'
      },
      ZECSTATS
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'monero',
    name: 'Monero',
    symbol: 'XMR',
    pool: null,
    category: 'token',
    chains: ['Monero'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote: 'Changed through network upgrades (hard forks).',
    status: 'live',
    why: 'Monero hides senders with CLSAG ring signatures and amounts with Bulletproofs+ range proofs, on Ed25519; it uses no pairing-friendly curve.',
    mitigation: null,
    valuation: { method: 'coingecko-mcap', id: 'monero' },
    site: 'https://www.getmonero.org',
    x: 'monero',
    sources: [
      {
        label: 'Moneropedia: Ring Confidential Transactions',
        url: 'https://www.getmonero.org/resources/moneropedia/ringCT.html'
      },
      {
        label: 'Moneropedia: Bulletproofs',
        url: 'https://www.getmonero.org/resources/moneropedia/bulletproofs.html'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'tornado-cash',
    name: 'Tornado Cash',
    symbol: 'TORN',
    pool: 'Classic pools',
    category: 'defi',
    chains: ['Ethereum', 'BNB Chain', 'Arbitrum', 'Gnosis'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote: 'The pool contracts are immutable; users leave by withdrawing.',
    status: 'live',
    why: 'Withdrawals are approved by a Groth16 verifier over BN254. The Ethereum Foundation names Tornado Cash first among the systems that rely on BN254.',
    mitigation: 'migration-required',
    valuation: { method: 'defillama', slug: 'tornado-cash' },
    site: null,
    x: null,
    sources: [
      EF_WARNING,
      { label: 'tornado-core on GitHub', url: 'https://github.com/tornadocash/tornado-core' }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  {
    id: 'railgun',
    name: 'RAILGUN',
    symbol: 'RAIL',
    pool: 'Shielded pool',
    category: 'defi',
    chains: ['Ethereum', 'Arbitrum', 'BNB Chain', 'Polygon'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'RAILGUN says v2 is upgradable and v3 is modular, so it can adopt newer proving systems.',
    status: 'live',
    why: 'Shielded transfers are checked by Groth16 proofs over BN254. The Ethereum Foundation names RAILGUN as depending on BN254.',
    mitigation: 'upgrade-planned',
    valuation: { method: 'defillama', slug: 'railgun' },
    site: 'https://railgun.org',
    x: 'RAILGUN_Project',
    sources: [
      EF_WARNING,
      { label: 'RAILGUN documentation', url: 'https://docs.railgun.org/' },
      { label: 'RAILGUN contracts on GitHub', url: 'https://github.com/Railgun-Privacy/contract' }
    ],
    posts: [
      {
        url: 'https://x.com/RAILGUN_Project/status/2129618103109587330',
        stance: 'mitigation-planned'
      },
      {
        url: 'https://x.com/RAILGUN_Project/status/2129601273343402406',
        stance: 'mitigation-planned'
      }
    ],
    lastVerified: '2026-12-07'
  },
  {
    id: 'privacy-pools-v1',
    name: 'Privacy Pools v1',
    symbol: null,
    pool: 'v1',
    category: 'defi',
    chains: ['Ethereum', 'Arbitrum', 'Optimism'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote: 'The team says v1 is immutable.',
    status: 'live',
    why: 'Deposits and withdrawals are proven with Groth16 over BN254. The Ethereum Foundation names Privacy Pools as depending on BN254; the team says a break would not reveal who made a proof.',
    mitigation: 'investigating',
    valuation: { method: 'defillama', slug: 'privacy-pools-v1' },
    site: 'https://privacypools.com',
    x: '0xprivacypools',
    sources: [
      EF_WARNING,
      { label: 'Privacy Pools documentation', url: 'https://docs.privacypools.com/' },
      {
        label: 'privacy-pools-core on GitHub',
        url: 'https://github.com/0xbow-io/privacy-pools-core'
      }
    ],
    posts: PRIVACY_POOLS_POSTS,
    lastVerified: '2026-12-07'
  },
  {
    id: 'privacy-pools-v2',
    name: 'Privacy Pools v2',
    symbol: null,
    pool: 'v2',
    category: 'defi',
    chains: ['Ethereum', 'Base', 'BNB Chain', 'Optimism'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote: 'The team says v2 is upgradeable and work on its cryptography has started.',
    status: 'live',
    why: 'Deposits and withdrawals are proven with Groth16 over BN254. The Ethereum Foundation names Privacy Pools as depending on BN254; the team says a break would not reveal who made a proof.',
    mitigation: 'upgrade-planned',
    valuation: { method: 'defillama', slug: 'privacy-pools-v2' },
    site: 'https://privacypools.com',
    x: '0xprivacypools',
    sources: [
      EF_WARNING,
      { label: 'Privacy Pools documentation', url: 'https://docs.privacypools.com/' },
      {
        label: 'privacy-pools-core on GitHub',
        url: 'https://github.com/0xbow-io/privacy-pools-core'
      }
    ],
    posts: PRIVACY_POOLS_POSTS,
    lastVerified: '2026-12-07'
  },
  {
    id: 'zk-money',
    name: 'zk.money',
    symbol: null,
    pool: 'Aztec Connect (closed)',
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'PLONK',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'partial',
    upgradeNote:
      'Aztec Labs says Oxide, a second independent check, now guards withdrawals; the class changes once that is verified here.',
    status: 'sunset',
    why: 'zk.money is the front end of Aztec Connect, whose remaining funds leave through proofs verified over BN254.',
    mitigation: 'resolved',
    valuation: { method: 'defillama', slug: 'zk.money' },
    site: 'https://zk.money',
    x: 'zk_money',
    sources: [
      {
        label: 'Aztec Labs: Oxide, a security protocol for onchain privacy',
        url: 'https://www.aztec-labs.com/blog/oxide.html'
      },
      EF_WARNING
    ],
    posts: [{ url: 'https://x.com/AztecLabs_/status/2129661069895336125', stance: 'affected' }],
    lastVerified: '2026-12-07'
  },
  {
    id: 'aztec-network',
    name: 'Aztec Network',
    symbol: 'AZTEC',
    pool: null,
    category: 'network',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'UltraHonk (Barretenberg)',
    curves: ['bn254', 'other'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'live',
    why: 'Aztec’s proofs use BN254 and its companion curve Grumpkin; how much of the network’s value rests on them is still being checked.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason: 'No verified figure yet for the value held in the network.'
    },
    site: 'https://aztec.network',
    x: 'aztecnetwork',
    sources: [{ label: 'Aztec documentation', url: 'https://docs.aztec.network/' }],
    posts: [],
    lastVerified: '2026-12-07'
  }
]
