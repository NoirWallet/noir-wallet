/**
 * Every privacy asset, pool, protocol and network the dashboard tracks, with its classification.
 * This file is the dashboard's record of risk judgments: change it through a reviewed pull request,
 * cite a source for every judgment, and update lastVerified when a row is checked again. A risk
 * class changes only once an upgrade is live and verified; a plan goes in `mitigation`.
 */
import type { Entry } from './types'

export const REGISTRY: readonly Entry[] = [
  /* confidence: high. proof system: JoinSplit statement: BCTV14 over BN-254 before Sapling activation, Groth16 over BLS12-381 after. ZecStats reports about 12,224 ZEC still in Sprout (pools.sprout and upgrade.post.sproutFrozenZec, 2026-12-07). ZIP 2003 says Sprout funds are not burned or unissued, only unspendable. ZIP 2003 also states that after Sapling the Sprout proving system and curves became Groth16/BLS12-381, so the BN-254 part is historic (BCTV14 proofs from before Sapling). ZIP 211 (final) already stopped new value entering Sprout before NU7. */
  {
    id: 'zcash-sprout',
    name: 'Zcash — Sprout',
    symbol: 'ZEC',
    pool: 'Sprout pool',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'BCTV14, then Groth16',
    curves: ['bn254', 'bls12-381'],
    risk: 'frozen',
    curveDependency: true,
    fundExposure: false,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote:
      'NU7 (ZIP 259, activated 2026-11-06) disallows v4 transactions, the only format that can carry Sprout JoinSplits (ZIP 2003). ZIP 2003 calls re-enabling a theoretical possibility only.',
    status: 'sunset',
    why: 'Sprout JoinSplit proofs used BCTV14 over BN-254 before Sapling and Groth16 over BLS12-381 afterwards, but since NU7 no Sprout spend is valid, so the remaining Sprout balance is frozen.',
    mitigation: null,
    valuation: {
      method: 'zecstats',
      pool: 'sprout'
    },
    site: 'https://z.cash/',
    x: 'zcash',
    sources: [
      {
        label: 'ZIP 259: Deployment of the NU7 Network Upgrade',
        url: 'https://zips.z.cash/zip-0259'
      },
      {
        label: 'ZIP 2003: Disallow version 4 transactions',
        url: 'https://zips.z.cash/zip-2003'
      },
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZecStats API documentation',
        url: 'https://zecstats.org/api'
      },
      {
        label: 'ZecStats summary snapshot',
        url: 'https://zecstats.org/api/zec/summary'
      },
      {
        label: 'Zcash ZIP index',
        url: 'https://zips.z.cash/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 over BLS12-381 (Spend and Output statements); Jubjub as embedded curve for commitments, RedJubjub signatures and note key agreement. Protocol spec: Groth16 with BLS12-381 proves Sapling Spend/Output; Sapling key agreement is Diffie-Hellman on Jubjub (spec 5.4.5.3). Privacy is marked not exposed because ZIP 2005 says Groth16 proofs do not leak information relevant to privacy; ZIP 2005 also says one discrete log on BLS12-381 suffices for attacks on Sapling. The EF 2026-12-06 post does not mention BLS12-381, so no source here says BLS12-381 is affected. ZecStats: about 256k ZEC in Sapling on 2026-12-07, down from about 569k on 2026-07-30 (migration to Ironwood). NU7 disallows v4 transactions; Sapling continues in v5/v6. */
  {
    id: 'zcash-sapling',
    name: 'Zcash — Sapling',
    symbol: 'ZEC',
    pool: 'Sapling pool',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-381', 'other'],
    risk: 'bls12-381',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Pools can be retired or replaced by network upgrade (ZIP 200). ZIP 2005 expects Sapling funds to move to Ironwood before any Sapling shutdown. A ZIP to disable Sapling deposits is only a draft in the ZIP index; none deployed.',
    status: 'live',
    why: "Sapling's Spend and Output zk-SNARKs are Groth16 over BLS12-381, so a break of that curve would let an attacker forge proofs and counterfeit value in the pool (bounded by the turnstile), while note encryption uses Jubjub, not the pairing curve.",
    mitigation: 'no-response',
    valuation: {
      method: 'zecstats',
      pool: 'sapling'
    },
    site: 'https://z.cash/',
    x: 'zcash',
    sources: [
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZIP 2005: Ironwood Quantum Recoverability',
        url: 'https://zips.z.cash/zip-2005'
      },
      {
        label: 'ZIP 2003: Disallow version 4 transactions',
        url: 'https://zips.z.cash/zip-2003'
      },
      {
        label: 'Zcash ZIP index',
        url: 'https://zips.z.cash/'
      },
      {
        label: 'ZecStats API documentation',
        url: 'https://zecstats.org/api'
      },
      {
        label: 'ZecStats summary snapshot',
        url: 'https://zecstats.org/api/zec/summary'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Halo 2 (Orchard Action circuit), no trusted setup. Not a curve issue: a soundness bug in the Orchard Action circuit's variable-base scalar multiplication gadget (reported 2026-05-29) could have allowed balance violation; Orchard was switched off from block 3,363,426 and re-enabled with a corrected circuit in NU6.2 (ZIP 257). Because pre-fix proofs cannot be proven free of counterfeiting, NU6.3 closed Orchard to new value and sends migrations through the turnstile (ZecHub, ZIP 2006). ZecStats: about 311k ZEC left in Orchard on 2026-12-07, 90.5% of the activation balance migrated. */
  {
    id: 'zcash-orchard',
    name: 'Zcash — Orchard',
    symbol: 'ZEC',
    pool: 'Orchard pool (sealed)',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'NU6.2 replaced the Orchard Action verifying key (ZIP 257); NU6.3 made Orchard spend-only (ZIP 258, ZIP 2006).',
    status: 'sunset',
    why: 'Orchard proofs are Halo 2 over the Pallas/Vesta cycle with no pairing curve, and since NU6.3 (2026-07-28) the pool can only be spent from, with exits metered by the turnstile into Ironwood.',
    mitigation: null,
    valuation: {
      method: 'zecstats',
      pool: 'orchard'
    },
    site: 'https://z.cash/',
    x: 'zcash',
    sources: [
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZIP 257: Orchard temporary vulnerability mitigation and NU6.2',
        url: 'https://zips.z.cash/zip-0257'
      },
      {
        label: 'ZIP 258: Deployment of the NU6.3 Network Upgrade',
        url: 'https://zips.z.cash/zip-0258'
      },
      {
        label: 'ZIP 2006: Restricting Transfers into the Orchard Pool',
        url: 'https://zips.z.cash/zip-2006'
      },
      {
        label: 'ZecHub: Ironwood (NU6.3) explainer',
        url: 'https://github.com/ZecHub/zechub/blob/main/site/Zcash_Tech/Ironwood.md'
      },
      {
        label: 'ZecStats API documentation',
        url: 'https://zecstats.org/api'
      },
      {
        label: 'ZecStats summary snapshot',
        url: 'https://zecstats.org/api/zec/summary'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Halo 2 (Orchard protocol with the corrected Action circuit), no trusted setup; quantum-recoverable notes (ZIP 2005). What it is: a new shielded pool introduced by NU6.3 (ZIP 258); the protocol spec says the Ironwood pool uses the same shielded protocol as the Orchard pool, and Orchard is Halo 2 over Pallas/Vesta. ZIP 2006 describes it as the Orchard protocol with a corrected circuit. ZIP 2005 states that a single discrete log on Pallas/Vesta would break Orchard and Ironwood, i.e. the pool is not post-quantum. ZecStats: about 4.35M ZEC in Ironwood on 2026-12-07. */
  {
    id: 'zcash-ironwood',
    name: 'Zcash — Ironwood',
    symbol: 'ZEC',
    pool: 'Ironwood pool',
    category: 'pool',
    chains: ['Zcash'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Network upgrade path (ZIP 200). ZIP 2005 prepares a future Recovery Protocol so Ironwood funds could be recovered if discrete-log-based protocols must be disabled; no such protocol is deployed.',
    status: 'live',
    why: 'Ironwood (NU6.3, activated 2026-07-28 at height 3,428,143) reuses the Orchard shielded protocol, Halo 2 over Pallas/Vesta, with the corrected circuit, so no pairing curve secures it.',
    mitigation: null,
    valuation: {
      method: 'zecstats',
      pool: 'ironwood'
    },
    site: 'https://z.cash/',
    x: 'zcash',
    sources: [
      {
        label: 'ZIP 258: Deployment of the NU6.3 Network Upgrade',
        url: 'https://zips.z.cash/zip-0258'
      },
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZIP 2005: Ironwood Quantum Recoverability',
        url: 'https://zips.z.cash/zip-2005'
      },
      {
        label: 'ZIP 2006: Restricting Transfers into the Orchard Pool',
        url: 'https://zips.z.cash/zip-2006'
      },
      {
        label: 'ZIP 257: Orchard temporary vulnerability mitigation and NU6.2',
        url: 'https://zips.z.cash/zip-0257'
      },
      {
        label: 'ZecHub: Ironwood (NU6.3) explainer',
        url: 'https://github.com/ZecHub/zechub/blob/main/site/Zcash_Tech/Ironwood.md'
      },
      {
        label: 'The Block: Zcash activates Ironwood',
        url: 'https://www.theblock.co/news/ecosystems/2026-07-28-zcash-ironwood-upgrade-launching-new-shielded-pool-after-orchard-vulnerability-409934'
      },
      {
        label: 'ZecStats API documentation',
        url: 'https://zecstats.org/api'
      },
      {
        label: 'ZecStats summary snapshot',
        url: 'https://zecstats.org/api/zec/summary'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Zcash-derived Sprout JoinSplit (BCTV14/BN-254 before Sapling activation, Groth16/BLS12-381 after); rejected by consensus since Feb 15, 2019. Evidence is Pirate's own source on master (read 2026-12-07): main.cpp returns 'no more sprout after deadline' when tiptime >= KOMODO_SAPLING_DEADLINE (1550188800 = 2019-02-15), and a comment states Sprout JoinSplits are no longer permitted. The BN-254 part applies only to pre-Sapling JoinSplit proofs (inference from the Zcash spec; Pirate sets Sapling activation at height 152,855). Any ARRR left in Sprout after the deadline would be unspendable; the amount was not found. */
  {
    id: 'pirate-chain-sprout',
    name: 'Pirate Chain — Sprout',
    symbol: 'ARRR',
    pool: 'Sprout pool',
    category: 'pool',
    chains: ['Pirate Chain'],
    tech: ['zk'],
    proofSystem: 'BCTV14, then Groth16',
    curves: ['bn254', 'bls12-381'],
    risk: 'frozen',
    curveDependency: true,
    fundExposure: false,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote: null,
    status: 'sunset',
    why: "Pirate Chain's node code rejects Sprout JoinSplits after the Komodo Sapling deadline (2019-02-15), so Sprout's BN-254/BLS12-381 proofs exist only as history.",
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'No public per-pool balance source found; ARRR is one coin (CoinGecko id pirate-chain) and the Sprout/Sapling/Ironwood split is not published in the sources checked.'
    },
    site: 'https://piratechain.com/',
    x: 'PirateChain',
    sources: [
      {
        label: 'Pirate Chain main.cpp',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/src/main.cpp'
      },
      {
        label: 'Pirate Chain komodo_defs.h',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/src/komodo_defs.h'
      },
      {
        label: 'Pirate Chain chainparams.cpp',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/src/chainparams.cpp'
      },
      {
        label: 'Pirate Chain 6.0.0 release notes',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/doc/release-notes/release-notes-6.0.0.md'
      },
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 over BLS12-381 (Zcash Sapling Spend/Output circuits); Jubjub embedded curve. Sapling code is the Zcash lineage (the 6.0.0 notes mention Sapling zk-proof uniqueness checks and Sapling trusted-setup parameters); proof system and curve are taken from the Zcash spec and are not restated in Pirate's docs. Privacy marked not exposed on the same reasoning as Zcash Sapling (ZIP 2005). Non-curve caveat: 6.0.10 (2026-10-18) was a mandatory release fixing consensus flaws, including coin-import validation, and chainparams checkpoint comments say the chain resumed on 2026-10-19 after a restart. */
  {
    id: 'pirate-chain-sapling',
    name: 'Pirate Chain — Sapling',
    symbol: 'ARRR',
    pool: 'Sapling pool',
    category: 'pool',
    chains: ['Pirate Chain'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-381', 'other'],
    risk: 'bls12-381',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Consensus changes ship as mandatory node releases (6.0.0 added Ironwood; 6.0.10 was a mandatory security release).',
    status: 'live',
    why: "Pirate's Sapling pool (active since height 152,855) runs the Zcash Sapling protocol, Groth16 proofs over BLS12-381 with Jubjub, so funds in it rely on BLS12-381.",
    mitigation: 'no-response',
    valuation: {
      method: 'none',
      reason:
        'ARRR is one coin split between Sapling and Ironwood; no public per-pool balance source found. Whole-coin market cap is available from CoinGecko id pirate-chain.'
    },
    site: 'https://piratechain.com/',
    x: 'PirateChain',
    sources: [
      {
        label: 'Pirate Chain chainparams.cpp',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/src/chainparams.cpp'
      },
      {
        label: 'Pirate Chain 6.0.0 release notes',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/doc/release-notes/release-notes-6.0.0.md'
      },
      {
        label: 'Pirate Chain 6.0.10 release notes',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/doc/release-notes/release-notes-6.0.10.md'
      },
      {
        label: 'Pirate Chain explorer Insight API status (tip 4,245,131; node 6.0.14.50), 202…',
        url: 'https://explorer.pirate.black/insight-api-komodo/status?q=getInfo'
      },
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZIP 2005: Ironwood Quantum Recoverability',
        url: 'https://zips.z.cash/zip-2005'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Halo 2 over the Pallas curve (Orchard-derived), v6 transaction format. Pirate's 6.0.0 notes: Ironwood is 'built on the Halo2 proving system over the Pallas curve', began as an integration of Zcash's Orchard protocol and evolved into a distinct pool, and pulls 'the fix for the Orchard double-spend exploit identified upstream' (the notes' words). Activation was scheduled for 2026-10-03 19:00 UTC; chainparams.cpp hard-codes height 4,161,185 and labels that checkpoint 'Ironwood activation block', and later releases (6.0.10, 6.0.14) refer to Ironwood state, and the explorer's node reported height 4,245,131 on 2026-12-07, past the activation height. This is a separate implementation from Zcash's Ironwood pool, and whether it carries Zcash's ZIP 2005 recoverable notes is not stated. */
  {
    id: 'pirate-chain-ironwood',
    name: 'Pirate Chain — Ironwood',
    symbol: 'ARRR',
    pool: 'Ironwood pool',
    category: 'pool',
    chains: ['Pirate Chain'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Mandatory node releases; Ironwood activation is a consensus upgrade (UPGRADE_IRONWOOD).',
    status: 'live',
    why: "Pirate's own Ironwood pool, built from Zcash's Orchard protocol, uses Halo 2 over Pallas, so no pairing curve secures it.",
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'ARRR is one coin split between Sapling and Ironwood; no public per-pool balance source found. Whole-coin market cap is available from CoinGecko id pirate-chain.'
    },
    site: 'https://piratechain.com/',
    x: 'PirateChain',
    sources: [
      {
        label: 'Pirate Chain 6.0.0 release notes',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/doc/release-notes/release-notes-6.0.0.md'
      },
      {
        label: 'Pirate Chain chainparams.cpp',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/src/chainparams.cpp'
      },
      {
        label: 'Pirate Chain 6.0.10 release notes',
        url: 'https://github.com/PirateNetwork/pirate/blob/master/doc/release-notes/release-notes-6.0.10.md'
      },
      {
        label: 'Pirate Chain explorer Insight API status (tip 4,245,131; node 6.0.14.50), 202…',
        url: 'https://explorer.pirate.black/insight-api-komodo/status?q=getInfo'
      },
      {
        label: 'Zcash Protocol Specification v2026.9.1 [NU7], 2026-12-05',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: RingCT: CLSAG ring signatures and Bulletproofs+ range proofs over Ed25519; no zk-SNARK. Production crypto read from monero-project/monero master on 2026-12-07 (CLSAG_Gen, Bulletproofs+, Ed25519 base point comment). FCMP++ would replace ring signatures but its curve cycle also has no pairing; its mainnet timing is only reported by secondary press (testnet/stressnet fork 2026-10-05), not by a Monero release. */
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
    upgradeNote:
      'Hard forks. FCMP++ (membership proofs over a Helios/Selene curve cycle on Ed25519) is not on mainnet: the mainnet hard-fork table ends at version 16 and the latest release is v0.18.5.4 (2026-10-17).',
    status: 'live',
    why: "Monero's CLSAG ring signatures and Bulletproofs+ range proofs work over the Ed25519 group with no pairing curve, so neither funds nor privacy depend on BN254 or BLS12-381.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'monero'
    },
    site: 'https://www.getmonero.org/',
    x: 'monero',
    sources: [
      {
        label: 'Monero rctSigs.cpp',
        url: 'https://github.com/monero-project/monero/blob/master/src/ringct/rctSigs.cpp'
      },
      {
        label: 'Monero bulletproofs_plus.cc',
        url: 'https://github.com/monero-project/monero/blob/master/src/ringct/bulletproofs_plus.cc'
      },
      {
        label: 'Monero crypto-ops.c',
        url: 'https://github.com/monero-project/monero/blob/master/src/crypto/crypto-ops.c'
      },
      {
        label: 'Monero hardforks.cpp',
        url: 'https://github.com/monero-project/monero/blob/master/src/hardforks/hardforks.cpp'
      },
      {
        label: 'Monero GitHub release v0.18.5.4',
        url: 'https://github.com/monero-project/monero/releases/tag/v0.18.5.4'
      },
      {
        label: 'Monero blog: FCMP++ Optimization Competition Results (Helios/Selene tower cyc…',
        url: 'https://www.getmonero.org/2025/08/27/fcmp++-contest-final.html'
      },
      {
        label: 'CryptoTicker: FCMP++ stressnet fork on 2026-10-05, mainnet untouched',
        url: 'https://cryptoticker.io/en/monero-fcmp-stressnet-fork-october-2026/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: d/v-CLSAG ring signatures, Pedersen commitments and Bulletproofs+ (extended for Zarcanum staking) over Ed25519; confidential assets. Zano's own pages and the Zarcanum abstract do not name the curve; Ed25519 is read from the source (crypto-ops.c states the Ed25519 base point). No pairing, BN254 or BLS12-381 appears in the Zarcanum abstract, the features page or the crypto sources read. */
  {
    id: 'zano',
    name: 'Zano',
    symbol: 'ZANO',
    pool: null,
    category: 'token',
    chains: ['Zano'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'd/v-CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Hard forks in the config: HF4 (Zarcanum) at height 2,555,000 (2024-03-21), HF5 at 3,076,400 (2025-03-18); HF6/HF7 are configured after height 3,833,000.',
    status: 'live',
    why: "Zano's CLSAG ring signatures, Pedersen commitments and Bulletproofs+ range proofs (Zarcanum) are built on the Ed25519 group inherited from CryptoNote code, with no pairing curve.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'zano'
    },
    site: 'https://zano.org',
    x: 'zano_project',
    sources: [
      {
        label: 'Zano features page',
        url: 'https://zano.org/features'
      },
      {
        label: 'Zarcanum paper, ePrint 2021/1478',
        url: 'https://eprint.iacr.org/2021/1478'
      },
      {
        label: 'Zano source: crypto-ops.c',
        url: 'https://github.com/hyle-team/zano/blob/master/src/crypto/crypto-ops.c'
      },
      {
        label: 'Zano source: range_proof_bpp.h',
        url: 'https://github.com/hyle-team/zano/blob/master/src/crypto/range_proof_bpp.h'
      },
      {
        label: 'Zano currency_config.h',
        url: 'https://github.com/hyle-team/zano/blob/master/src/currency_core/currency_config.h'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Monero-derived RingCT: CLSAG ring signatures and Bulletproofs/Bulletproofs+ range proofs over Ed25519. Official docs do not list the primitives; the classification is read from the repository (the dev branch tree has no BLS, BN254, bridge or zk-proof files). Which RCT type is mandatory at the current hard fork was not checked. The Proto privacy tokens are testnet only and the post names no cryptography. Beldex Research Labs' ZK age-verification work (2026-04-16) uses Schnorr, Pedersen and range proofs and is not part of BDX transactions. */
  {
    id: 'beldex',
    name: 'Beldex',
    symbol: 'BDX',
    pool: null,
    category: 'token',
    chains: ['Beldex'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      "Hard-fork-gated consensus rules in blockchain.cpp (e.g. hf17_POS, hf18_bns); v7.0.4 released 2026-09-23. A testnet hard fork 'Proto' at block 4,242,200 adds privacy tokens (confidential assets); mainnet is only 'planned'.",
    status: 'live',
    why: "Beldex's layer 1 is a Monero-derived chain whose source contains CLSAG ring signatures and Bulletproofs/Bulletproofs+ over Ed25519 and no pairing-curve code, so no BN254 or BLS12-381 secures funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'beldex'
    },
    site: 'https://www.beldex.io/',
    x: 'BeldexCoin',
    sources: [
      {
        label: 'Beldex-Coin/beldex rctSigs.cpp',
        url: 'https://github.com/Beldex-Coin/beldex/blob/dev/src/ringct/rctSigs.cpp'
      },
      {
        label: 'Beldex-Coin/beldex rctTypes.h',
        url: 'https://github.com/Beldex-Coin/beldex/blob/dev/src/ringct/rctTypes.h'
      },
      {
        label: 'Beldex-Coin/beldex blockchain.cpp',
        url: 'https://github.com/Beldex-Coin/beldex/blob/dev/src/cryptonote_core/blockchain.cpp'
      },
      {
        label: 'Beldex-Coin/beldex crypto-ops.c',
        url: 'https://github.com/Beldex-Coin/beldex/blob/dev/src/crypto/crypto-ops.c'
      },
      {
        label: 'Beldex v7.0.4 release',
        url: 'https://github.com/Beldex-Coin/beldex/releases/tag/v7.0.4'
      },
      {
        label: 'Hackernoon (Beldex-authored): Proto testnet hard fork and privacy token stand…',
        url: 'https://hackernoon.com/proto-enables-privacy-token-standard-on-beldex-testnet-when-privacy-is-built-into-the-token-itself'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Monero-derived RingCT (source has CLSAG and Bulletproofs+ types) over Ed25519; RandomWOW proof of work. Release notes say v0.11.6.0 ports Monero v0.18.5.3 security fixes; repository pushed 2026-12-06. Which RCT type is mandatory on Wownero mainnet and its hard-fork history were not checked. */
  {
    id: 'wownero',
    name: 'Wownero',
    symbol: 'WOW',
    pool: null,
    category: 'token',
    chains: ['Wownero'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'live',
    why: 'Wownero is a Monero code fork, so its ring signatures and range proofs run over Ed25519 with no pairing curve.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Wownero is not on CoinGecko (api/v3/coins/wownero returns 'coin not found'); CoinPaprika lists wow-wownero but returns no ticker or market cap."
    },
    site: 'https://wownero.org',
    x: null,
    sources: [
      {
        label: 'wownero/wownero repository',
        url: 'https://github.com/wownero/wownero/releases/tag/v0.11.6.0'
      },
      {
        label: 'wownero crypto-ops.c',
        url: 'https://github.com/wownero/wownero/blob/master/src/crypto/crypto-ops.c'
      },
      {
        label: 'wownero rctTypes.h',
        url: 'https://github.com/wownero/wownero/blob/master/src/ringct/rctTypes.h'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: RingCT: MLSAG + Bulletproofs (ring size 5) before hard fork 14; CLSAG + Bulletproofs+ (ring size 16) from hard fork 14, all over Ed25519. HF14 (CLSAG + Bulletproofs+, ring size 16) was scheduled for block 4,480,000 (~2026-11-10); the public API reported mainnet height 4,519,563 on 2026-12-07, past that height, but the fork's activation was not read directly from the chain. Release notes say hardware wallets cannot sign HF14 transactions. */
  {
    id: 'nerva',
    name: 'Nerva',
    symbol: 'XNV',
    pool: null,
    category: 'token',
    chains: ['Nerva'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Mandatory hard forks: HF13 at block 4,320,000 (~2026-07-21) and HF14 at block 4,480,000 (~2026-11-10).',
    status: 'live',
    why: 'Nerva is a Monero-derived CryptoNote chain whose ring signatures and Bulletproofs variants run over Ed25519, so no pairing curve secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'nerva'
    },
    site: 'https://nerva.one/',
    x: 'NervaCurrency',
    sources: [
      {
        label: 'Nerva v0.4.0.0 release notes',
        url: 'https://github.com/nerva-project/nerva/releases/tag/v0.4.0.0'
      },
      {
        label: 'Nerva crypto-ops.c',
        url: 'https://github.com/nerva-project/nerva/blob/master/src/crypto/crypto-ops.c'
      },
      {
        label: 'Nerva rctTypes.h',
        url: 'https://github.com/nerva-project/nerva/blob/master/src/ringct/rctTypes.h'
      },
      {
        label: 'Nerva public API get_info (mainnet height 4,519,563), 2026-12-07',
        url: 'https://api.nerva.one/daemon/explorer/index.php?endpoint=get_info'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Monero-derived ring signatures and RingCT (source has CLSAG and Bulletproofs+ types) over Ed25519; Djed-style reserve mechanism. The chain is running (explorer reported height 923,943 at hard fork 11 on 2026-12-07), but the last GitHub release is v2.3.0 (2025-06-11) and the last commit is 2025-06-10, so the codebase has been quiet for 18 months. In 2025 Zephyr ran audit hard forks and invalidated old asset types (ZEPH, ZEPHUSD, ZEPHRSV, ZYIELD). CoinGecko mcap covers ZEPH only, not ZSD/ZRS/ZYS. */
  {
    id: 'zephyr-protocol',
    name: 'Zephyr Protocol',
    symbol: 'ZEPH',
    pool: null,
    category: 'token',
    chains: ['Zephyr'],
    tech: ['ring-signature', 'stealth-address'],
    proofSystem: 'CLSAG + Bulletproofs+',
    curves: ['ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Hard forks v7 (block 433,000, hotfix), v8 audit (481,500), v10 (511,000) and v11 (536,000) in 2025.',
    status: 'live',
    why: 'Zephyr is a Monero fork that gets its untraceability from ring signatures over Ed25519 and adds a reserve-backed stablecoin mechanism, with no pairing curve.',
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'zephyr-protocol'
    },
    site: 'https://www.zephyrprotocol.com/',
    x: 'zephyr_org',
    sources: [
      {
        label: 'ZephyrProtocol/zephyr README',
        url: 'https://github.com/ZephyrProtocol/zephyr/blob/master/README.md'
      },
      {
        label: 'Zephyr v2.3.0 release',
        url: 'https://github.com/ZephyrProtocol/zephyr/releases/tag/v2.3.0'
      },
      {
        label: 'Zephyr crypto-ops.c',
        url: 'https://github.com/ZephyrProtocol/zephyr/blob/master/src/crypto/crypto-ops.c'
      },
      {
        label: 'Zephyr rctTypes.h',
        url: 'https://github.com/ZephyrProtocol/zephyr/blob/master/src/ringct/rctTypes.h'
      },
      {
        label: 'Zephyr explorer networkinfo (height 923,943, hard fork 11, ~23.6 MH/s), 2026-…',
        url: 'https://explorer.zephyrprotocol.com/api/networkinfo'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (Spend, Output and Convert circuits derived from Zcash Sapling) over BLS12-381 with Jubjub; Phase 2 MPC on Zcash's Powers of Tau. Privacy marked not exposed from the same Groth16 zero-knowledge reasoning as ZIP 2005 (MASP reuses the Sapling design); not separately analysed by Namada. DefiLlama's TVL counts only non-native tokens in the MASP and shows about $361 on 2026-12-07, so NAM held in the MASP is not valued. NAM has no CoinGecko market data and CoinPaprika's nam-namada ticker returns 'id not found'. */
  {
    id: 'namada-masp',
    name: 'Namada — MASP',
    symbol: 'NAM',
    pool: 'MASP',
    category: 'pool',
    chains: ['Namada'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-381', 'other'],
    risk: 'bls12-381',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote:
      'Protocol upgrades go through on-chain governance, but a new circuit or curve needs a new trusted-setup phase 2 (Namada spec).',
    status: 'live',
    why: 'The MASP circuits are Sapling-derived Groth16 proofs over BLS12-381 (nam-blstrs, nam-bellperson with groth16), so shielded funds rely on BLS12-381.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'namada-shielded-pools'
    },
    site: 'https://namada.net',
    x: 'namada',
    sources: [
      {
        label: 'namada-net/masp masp_proofs/Cargo.toml',
        url: 'https://github.com/namada-net/masp/blob/main/masp_proofs/Cargo.toml'
      },
      {
        label: 'namada-net/masp README',
        url: 'https://github.com/namada-net/masp'
      },
      {
        label: 'Namada specs: Trusted setup',
        url: 'https://specs.namada.net/modules/masp/trusted-setup'
      },
      {
        label: 'DefiLlama: Namada Shielded Pools',
        url: 'https://defillama.com/protocol/namada-shielded-pools'
      },
      {
        label: 'ZIP 2005: Ironwood Quantum Recoverability',
        url: 'https://zips.z.cash/zip-2005'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 over BLS12-377 (arkworks) with the decaf377 group on an Edwards curve over the BLS12-377 scalar field. Cryptography is confirmed in code. Status is unknown because the latest release is from 2026-01-24, the project's site returned 403 and public RPC probes failed from this machine, so liveness in December 2026 was not verified. */
  {
    id: 'penumbra',
    name: 'Penumbra',
    symbol: 'UM',
    pool: null,
    category: 'network',
    chains: ['Penumbra'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-377'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote:
      'Consensus-breaking releases ship through chain upgrades (v2.1.0, 2025-08-28), but Groth16 needs a setup per proof statement (Penumbra docs).',
    status: 'unknown',
    why: "Penumbra's spend and output proofs are Groth16 over BLS12-377 with decaf377, a curve family that is neither BN254 nor BLS12-381.",
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "UM is not on CoinGecko (search returns only Penumbra xStock tokens); DefiLlama's penumbra-dex is flagged dead from 2025-12-01 with a last TVL point in mid-2025."
    },
    site: 'https://penumbra.zone',
    x: 'penumbrazone',
    sources: [
      {
        label: 'penumbra proof-params lib.rs',
        url: 'https://github.com/penumbra-zone/penumbra/blob/main/crates/crypto/proof-params/src/lib.rs'
      },
      {
        label: 'Penumbra protocol docs: Proofs',
        url: 'https://protocol.penumbra.zone/main/crypto/proofs.html'
      },
      {
        label: 'Penumbra protocol docs: decaf377',
        url: 'https://protocol.penumbra.zone/main/crypto/decaf377.html'
      },
      {
        label: 'Penumbra releases',
        url: 'https://github.com/penumbra-zone/penumbra/releases'
      },
      {
        label: 'DefiLlama: Penumbra Dex',
        url: 'https://defillama.com/protocol/penumbra-dex'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Varuna zkSNARK (snarkVM) over BLS12-377 with an Edwards-BLS12 embedded curve; snarkVM includes a KZG10 polynomial-commitment module. Valuation caveat: CoinGecko market cap counts all ALEO, and a share of balances is likely public (no shielded-balance source found). The snarkVM repository moved to aleo-labs-protocol/snarkVM. DefiLlama slug shield-swap is an Aleo DEX (about $2.05M TVL on 2026-12-07), not a separate row in this group. */
  {
    id: 'aleo',
    name: 'Aleo',
    symbol: 'ALEO',
    pool: null,
    category: 'network',
    chains: ['Aleo'],
    tech: ['zk'],
    proofSystem: 'Varuna',
    curves: ['bls12-377'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'snarkVM carries versioned program keys (CREDITS_V0 and CREDITS) and network upgrades through consensus versions.',
    status: 'live',
    why: "Aleo's mainnet proofs are Varuna zkSNARKs whose pairing curve is BLS12-377 (snarkVM environment: PairingCurve = Bls12_377), which is neither BN254 nor BLS12-381.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'aleo'
    },
    site: 'https://www.aleo.org/',
    x: 'AleoHQ',
    sources: [
      {
        label: 'snarkVM environment.rs',
        url: 'https://github.com/aleo-labs-protocol/snarkVM/blob/staging/console/network/environment/src/environment.rs'
      },
      {
        label: 'snarkVM mainnet_v0.rs',
        url: 'https://github.com/aleo-labs-protocol/snarkVM/blob/staging/console/network/src/mainnet_v0.rs'
      },
      {
        label: 'snarkVM Varuna module',
        url: 'https://github.com/aleo-labs-protocol/snarkVM/blob/staging/algorithms/src/snark/varuna/mod.rs'
      },
      {
        label: 'DefiLlama: Shield Swap, a confidential AMM on Aleo',
        url: 'https://defillama.com/protocol/shield-swap'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. TEE trust has its own non-curve risks that this classification does not cover. 2026 events: a June 2026 exploit of the Axelar-Secret IBC bridge ($4.7M of bridged assets, SCRT itself unaffected, per Cointelegraph) and a July 2026 proposal to move SCRT to Arbitrum. Search results (not verified by a primary source) also report a ~1.079B SCRT remediation mint in August 2026; CoinGecko's circulating supply (701.7M on 2026-12-07) may not reflect it. Exact curves used by Secret's encryption were not checked, hence curves unknown. */
  {
    id: 'secret-network',
    name: 'Secret Network',
    symbol: 'SCRT',
    pool: null,
    category: 'network',
    chains: ['Secret Network'],
    tech: ['tee'],
    proofSystem: 'TEE (Intel SGX)',
    curves: ['unknown'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Chain upgrades continue (operator docs target secretd 1.27.2 with a 1.27.3 upgrade page, updated 2026-10-03). Web search results describe a January 2026 roadmap post aiming to drop the SGX hardware requirement (that page returned 404 here, so unverified); the operator docs updated 2026-10-03 still require SGX.',
    status: 'live',
    why: "Secret's contract privacy comes from Intel SGX enclaves that every mainnet node must run, not from pairing-based proofs, so BN254 and BLS12-381 do not secure funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'secret'
    },
    site: 'https://scrt.network',
    x: 'SecretRebooted',
    sources: [
      {
        label: 'scrtlabs/SecretNetwork README',
        url: 'https://github.com/scrtlabs/SecretNetwork'
      },
      {
        label: 'Secret docs: SGX prerequisites (SGX with FLC and DCAP required; TDX and SEV-S…',
        url: 'https://docs.scrt.network/operators/sgx'
      },
      {
        label: 'Secret3dev/SecretNetwork community-continuance repo README',
        url: 'https://github.com/Secret3dev/SecretNetwork/tree/secretcommunity-release-1'
      },
      {
        label: 'Cointelegraph: Secret Network cites AI exploit risks in proposed Arbitrum mov…',
        url: 'https://cointelegraph.com/news/secret-network-cites-ai-exploit-risks-in-proposed-arbitrum-move'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: TFHE fully homomorphic encryption; threshold MPC key management (13 nodes, two-thirds threshold; docs example 9 of 13) inside AWS Nitro Enclaves; zero-knowledge proofs of knowledge for encrypted inputs (TFHE-rs zk-pok over BLS12-446). The Zama protocol docs do not name the curve of the input proofs; BLS12-446 is read from the tfhe-rs library the protocol builds on. That crate also implements BLS12-381 and depends on ark-bls12-381, but tfhe::zk hard-wires Bls12_446, so a BLS12-381 deployment is not indicated, yet not confirmed either. Funds additionally rely on coprocessor majority, the KMS threshold and host-chain contracts, none of which use BN254 or BLS12-381 in the sources read. DefiLlama TVL (about $80.6M on 2026-12-07) measures public ERC-20 reserves behind confidential wrappers. */
  {
    id: 'zama-confidential-protocol',
    name: 'Zama — Confidential Protocol',
    symbol: 'ZAMA',
    pool: 'Confidential tokens',
    category: 'defi',
    chains: ['Ethereum', 'Arbitrum'],
    tech: ['fhe', 'mpc', 'tee', 'zk'],
    proofSystem: 'TFHE + threshold MPC',
    curves: ['other'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Protocol changes need majority operator approval; the litepaper plans a lattice-based post-quantum replacement for the input ZKPoK and ZK-MPC for the KMS.',
    status: 'live',
    why: "Zama's privacy rests on TFHE encryption with threshold MPC decryption, and its encrypted-input proofs are pairing-based proofs that the TFHE-rs library runs on a custom BLS12-446 curve, not on BN254 or BLS12-381.",
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'zama'
    },
    site: 'https://www.zama.org/',
    x: 'zama',
    sources: [
      {
        label: 'Zama Protocol litepaper',
        url: 'https://docs.zama.org/protocol/zama-protocol-litepaper'
      },
      {
        label: 'Zama docs: KMS',
        url: 'https://docs.zama.org/protocol/protocol/overview/kms.md'
      },
      {
        label: 'Zama docs: Coprocessor',
        url: 'https://docs.zama.org/protocol/protocol/overview/coprocessor.md'
      },
      {
        label: 'Zama docs: Confidential wrapper',
        url: 'https://docs.zama.org/protocol/protocol-apps/confidential-tokens/confidential-wrapper.md'
      },
      {
        label: 'tfhe-rs src/zk/mod.rs',
        url: 'https://github.com/zama-ai/tfhe-rs/blob/main/tfhe/src/zk/mod.rs'
      },
      {
        label: 'DefiLlama: Zama',
        url: 'https://defillama.com/protocol/zama'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. Judged from NEAR's own blog and docs: confidentiality comes from a permissioned private chain (FAR) with a private RPC and a TEE-based bridge, the blog says client-side ZK proving is eliminated, and external-chain custody is described as a Proof-of-Authority bridge or NEAR Chain Signatures threshold-MPC signing. None of these pages names a pairing curve. Not established: the TEE vendor for the bridge, how the Private PoA Bridge and the Treasury account are secured, and the validator set. Secondary articles disagree on whether ZK or MPC is involved (crypto.jobs says yes; Cryptobriefing and ValueTheMarkets say no), so treat medium confidence as conditional on the primary docs. The Agent API runs in an Intel TDX VM, which is a separate component. */
  {
    id: 'near-confidential-intents',
    name: 'NEAR — Confidential Intents',
    symbol: 'NEAR',
    pool: 'Confidential balances',
    category: 'defi',
    chains: ['NEAR'],
    tech: ['tee', 'mpc'],
    proofSystem: 'TEE bridge',
    curves: ['unknown'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'live',
    why: 'Confidential balances sit on a permissioned private NEAR fork reached through a TEE-based bridge, with deposits held by authority-based bridges and threshold-MPC signers, so privacy rests on operators and hardware rather than on a pairing-curve proof.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Confidential balances are not reported separately. DefiLlama's near-intents TVL (about $156M on 2026-12-07) covers all NEAR Intents and is only an upper bound."
    },
    site: 'https://near.com',
    x: 'NEARProtocol',
    sources: [
      {
        label: 'NEAR blog: Confidential Intents (private shard, permissioned validators, TEE-…',
        url: 'https://www.near.org/blog/confidential-intents'
      },
      {
        label: 'NEAR Intents docs: Confidential Intents for market makers',
        url: 'https://docs.near-intents.org/integration/market-makers/confidential-intents.md'
      },
      {
        label: 'NEAR Intents docs: Confidential Swaps quickstart',
        url: 'https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps.md'
      },
      {
        label: 'NEAR Intents docs: Token Bridges',
        url: 'https://docs.near-intents.org/integration/bridging/overview.md'
      },
      {
        label: 'NEAR Intents docs: Omni Bridge',
        url: 'https://docs.near-intents.org/learn/omni-bridge/how-it-works.md'
      },
      {
        label: 'DefiLlama: NEAR Intents',
        url: 'https://defillama.com/protocol/near-intents'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. Risk is review because the protocol appears to be out of production, not because of a curve: if it were live, the dependency would be Secret's SGX enclaves (class other). The deprecation comes from DefiLlama's data (hallmarks dated 2026-08-13, TVL points of about $160k, $253k and $16k on 2026-08-12 falling to zero by 2026-10-05), not from a Shade announcement, which was not found. App-level contracts and audits were not reviewed. Web results mention a CoinGecko page with roughly $0.72M fully diluted value earlier in 2026, but the CoinGecko API no longer finds the id. */
  {
    id: 'shade-protocol',
    name: 'Shade Protocol',
    symbol: 'SHD',
    pool: null,
    category: 'defi',
    chains: ['Secret Network'],
    tech: ['tee'],
    proofSystem: 'TEE (Intel SGX)',
    curves: ['unknown'],
    risk: 'review',
    curveDependency: null,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'sunset',
    why: "Shade's private DeFi apps ran as Secret Network contracts, so their privacy came from Secret's SGX enclaves, but DefiLlama marks ShadeSwap and ShadeLend deprecated on 2026-08-13 with TVL at zero since early October 2026, so the protocol may no longer be in production.",
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Not in production per DefiLlama (apps flagged dead from 2026-09-01, TVL zero). CoinGecko API id shade-protocol returned 'coin not found' on 2026-12-07; CoinPaprika's only match is the unrelated 'Shade Cash'."
    },
    site: 'https://shadeprotocol.io',
    x: 'Shade_Protocol',
    sources: [
      {
        label: 'DefiLlama: Shade Protocol parent',
        url: 'https://defillama.com/protocol/shade-protocol'
      },
      {
        label: 'DefiLlama: ShadeSwap on Secret',
        url: 'https://defillama.com/protocol/shadeswap'
      },
      {
        label: 'DefiLlama: ShadeLend on Secret',
        url: 'https://defillama.com/protocol/shadelend'
      },
      {
        label: 'scrtlabs/SecretNetwork README',
        url: 'https://github.com/scrtlabs/SecretNetwork'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Halo 2 (Orchard shielded protocol); curves not named in Dash docs. Dash's docs say the pool uses the Orchard protocol with Halo 2 and name no curve. The code shows the pool is built on Dash's fork of the orchard crate (tag dashified-0.14.1, crate version 0.14.0, 2026-06-02 changelog) with halo2_gadgets 0.5 and pasta_curves, i.e. the post-fix release that ZIP 257 names (orchard 0.14.0, halo2_gadgets 0.5.0) and whose builder defaults to the FixedPostNu6_2 circuit; the changes in Dash's fork were not diffed. Mainnet activation on 2026-07-17 comes from one secondary article; the docs page gives no date. Dash Core layer 1 has no shielded pool in these sources (the docs list Core only as an asset-lock source and withdrawal destination). Dash Core uses BLS12-381 for masternode signatures (bls-dash), which under the dashboard rules is not exposure by itself. */
  {
    id: 'dash-shielded',
    name: 'Dash — Shielded',
    symbol: 'DASH',
    pool: 'Platform shielded pool',
    category: 'pool',
    chains: ['Dash Platform (Evolution)'],
    tech: ['zk'],
    proofSystem: 'Halo 2',
    curves: ['pallas-vesta'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      "Platform ships protocol versions; the pool is built on Dash's fork of the orchard crate (tag dashified-0.14.1).",
    status: 'live',
    why: 'Dash Core has no shielded pool; the pool on Dash Platform uses the Orchard protocol, Halo 2 over Pallas/Vesta with the corrected circuit, so no pairing curve secures it.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason: 'No public source found for the Platform shielded-pool balance.'
    },
    site: 'https://www.dash.org',
    x: 'dashpay',
    sources: [
      {
        label: 'Dash Platform docs: Shielded Pool',
        url: 'https://docs.dash.org/projects/platform/en/latest/docs/explanations/shielded-pool.html'
      },
      {
        label: 'Cryptopolitan: Dash launches Zcash Orchard technology on Evolution, mainnet a…',
        url: 'https://cryptopolitan.com/dash-launch-zcash-orchard-technology/'
      },
      {
        label: 'dashpay/grovedb grovedb-commitment-tree Cargo.toml',
        url: 'https://github.com/dashpay/grovedb/blob/master/grovedb-commitment-tree/Cargo.toml'
      },
      {
        label: 'dashpay/orchard Cargo.toml and CHANGELOG at dashified-0.14.1',
        url: 'https://github.com/dashpay/orchard/blob/dashified-0.14.1/Cargo.toml'
      },
      {
        label: 'ZIP 257: Orchard temporary vulnerability mitigation and NU6.2',
        url: 'https://zips.z.cash/zip-0257'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: CoinShuffle++ mixing (DiceMix Light variant) with sntrup4591761 post-quantum key exchange; no zk-SNARK; coins secured by secp256k1 signatures. Decred's docs state outputs are mixed via a central coordinating server that learns which inputs and change addresses belong to each peer, and that amounts stay publicly visible; these are privacy limits, not curve exposure. The docs name no curve; secp256k1 and the post-quantum KEM come from the go.mod dependencies of dcrd and its mixing module. */
  {
    id: 'decred-stakeshuffle',
    name: 'Decred',
    symbol: 'DCR',
    pool: 'StakeShuffle mixing',
    category: 'token',
    chains: ['Decred'],
    tech: ['coinjoin'],
    proofSystem: 'CoinShuffle++ mixing',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Mixing is opt-in and was upgraded in v1.7 (2022-01-24), which added post-quantum secure mixing to StakeShuffle (Decred release post).',
    status: 'live',
    why: "StakeShuffle is a CoinShuffle++ mixer that uses no zk-SNARK or pairing, and the mixed coins stay secured by Decred's secp256k1 signatures, so neither BN254 nor BLS12-381 secures funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'decred'
    },
    site: 'https://decred.org/',
    x: 'decredproject',
    sources: [
      {
        label: 'Decred docs: CoinShuffle++ overview',
        url: 'https://docs.decred.org/privacy/cspp/overview/'
      },
      {
        label: 'dcrd go.mod',
        url: 'https://github.com/decred/dcrd/blob/master/go.mod'
      },
      {
        label: 'dcrd mixing module go.mod',
        url: 'https://github.com/decred/dcrd/blob/master/mixing/go.mod'
      },
      {
        label: 'Decred 1.7 release post: post-quantum secure mixing added to StakeShuffle, 20…',
        url: 'https://decred.org/news/2022-01-24-decred-releases-1.7/'
      },
      {
        label: 'dcrdata privacy-participation chart API',
        url: 'https://dcrdata.decred.org/api/chart/privacy-participation?axis=time&bin=day'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Spark: one-out-of-many (Grootle) membership proofs, Bulletproofs+ range proofs and Chaum/Schnorr proofs over secp256k1; no trusted setup. Firo's docs name no curve for Spark; secp256k1 is read from the libspark sources (GroupElement wraps secp256k1_gej). Spark Assets and Curve Trees are roadmap items in the 2025-09-28 post (a secondary article says Spark Assets launched in November 2025); the curve cycle Curve Trees would use is not stated and no pairing curve appears in the sources read. CoinGecko lists Firo under the id zcoin. */
  {
    id: 'firo-spark',
    name: 'Firo',
    symbol: 'FIRO',
    pool: 'Spark',
    category: 'token',
    chains: ['Firo'],
    tech: ['zk'],
    proofSystem: 'Spark (Grootle + Bulletproofs+)',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      "Spark replaced Lelantus ('Spark is live' post dated 2024-01-18) and Spark Names launched in 2025; Curve Trees (global anonymity set) is listed as forthcoming in the 2025-09-28 post.",
    status: 'live',
    why: "Spark's membership and range proofs are discrete-log proofs over secp256k1 with no trusted setup or pairing, so neither BN254 nor BLS12-381 secures funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'zcoin'
    },
    site: 'https://firo.org/',
    x: 'firoorg',
    sources: [
      {
        label: 'Firo README',
        url: 'https://github.com/firoorg/firo'
      },
      {
        label: 'Firo libspark params.h',
        url: 'https://github.com/firoorg/firo/blob/master/src/libspark/params.h'
      },
      {
        label: 'Firo libspark bpplus.h',
        url: 'https://github.com/firoorg/firo/blob/master/src/libspark/bpplus.h'
      },
      {
        label: 'Firo libspark grootle.h',
        url: 'https://github.com/firoorg/firo/blob/master/src/libspark/grootle.h'
      },
      {
        label: 'Firo secp256k1 GroupElement.h',
        url: 'https://github.com/firoorg/firo/blob/master/src/secp256k1/include/GroupElement.h'
      },
      {
        label: 'Firo tech page',
        url: 'https://www.firo.org/about/tech/'
      },
      {
        label: 'Firo turns 9 (Spark Assets, Curve Trees roadmap), 2025-09-28',
        url: 'https://firo.org/2025/09/28/Firo-turns-9.html'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Stealth addresses (ShadowCoin lineage) on secp256k1; Schnorr plus ML-DSA-44 signatures for the scheduled PoS and post-quantum rules; no zk-SNARK in the sources read. No shielded pool or ring-signature scheme appears in the repository README, and Verge's network-layer privacy features (Tor, I2P) were not checked, so CoinGecko market cap overstates privacy-protected value. The post-quantum messaging and PoS rules add ML-KEM-768, ML-DSA-44 and Schnorr, none of which is a pairing curve. */
  {
    id: 'verge',
    name: 'Verge',
    symbol: 'XVG',
    pool: null,
    category: 'token',
    chains: ['Verge'],
    tech: ['stealth-address'],
    proofSystem: 'Stealth addresses',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'v27.1.0 (2026-12-06) schedules post-quantum payments and bonds from mainnet height 9,759,120 and a PoW-to-PoS transition at 9,780,000; mainnet tip was 9,653,542 on 2026-12-07, so neither is active yet.',
    status: 'live',
    why: "Verge's stealth-address code uses secp256k1 (OpenSSL NID_secp256k1) and the repository describes no pairing-based proof system, so neither BN254 nor BLS12-381 secures funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'verge'
    },
    site: 'https://vergecurrency.com',
    x: 'vergecurrency',
    sources: [
      {
        label: 'Verge Core README',
        url: 'https://github.com/vergecurrency/verge'
      },
      {
        label: 'Verge stealth.cpp',
        url: 'https://github.com/vergecurrency/verge/blob/master/src/stealth.cpp'
      },
      {
        label: 'Verge mainnet tip height (mempool.vergecurrency.com), 2026-12-07',
        url: 'https://mempool.vergecurrency.com/api/blocks/tip/height'
      },
      {
        label: 'Verge v27.1.0 release',
        url: 'https://github.com/vergecurrency/verge/releases/tag/v27.1.0'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Mimblewimble: Pedersen-commitment confidential amounts with Bulletproofs range proofs via secp256k1-zkp (grin_secp256k1zkp 0.8.0, feature bullet-proof-sizing); Cuckoo Cycle proof of work. Valuation warning: CoinGecko shows circulating supply 871,023 GRIN and market cap about $10k on 2026-12-07, but consensus.rs sets the reward at 60 GRIN per 60-second block (1 GRIN per second) from the 2019-01-15 genesis, i.e. roughly 249M GRIN by December 2026, so the CoinGecko figure looks stale or wrong and understates the market cap by about 286 times. Treat Grin's value as unreliable until corrected. */
  {
    id: 'grin',
    name: 'Grin',
    symbol: 'GRIN',
    pool: null,
    category: 'token',
    chains: ['Grin'],
    tech: ['mimblewimble'],
    proofSystem: 'Mimblewimble + Bulletproofs',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Consensus code defines a scheduled hard-fork interval (HARD_FORK_INTERVAL = YEAR_HEIGHT / 2); latest release v5.5.2 (2026-10-09).',
    status: 'live',
    why: 'Grin hides amounts with Pedersen commitments and Bulletproofs from the secp256k1-zkp library, with no pairing-based proof, so neither BN254 nor BLS12-381 secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'CoinGecko’s circulating supply for Grin (about 0.87M) is far below the issued supply (about 249M), so its market cap is not reliable.'
    },
    site: 'https://grin.mw/',
    x: null,
    sources: [
      {
        label: 'Grin README',
        url: 'https://github.com/mimblewimble/grin'
      },
      {
        label: 'Grin util/Cargo.toml',
        url: 'https://github.com/mimblewimble/grin/blob/master/util/Cargo.toml'
      },
      {
        label: 'Grin core/src/consensus.rs',
        url: 'https://github.com/mimblewimble/grin/blob/master/core/src/consensus.rs'
      },
      {
        label: 'Grin core/src/genesis.rs',
        url: 'https://github.com/mimblewimble/grin/blob/master/core/src/genesis.rs'
      },
      {
        label: 'Grin v5.5.2 release',
        url: 'https://github.com/mimblewimble/grin/releases/tag/v5.5.2'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: LelantusMW (Mimblewimble plus Lelantus) with Bulletproofs range proofs on secp256k1 (secp256k1 library in core/ecc_native.h). Not a curve issue but relevant for supply integrity: per Beam's disclosure, a Fiat-Shamir transcript error in Beam's own Bulletproofs inner-product argument (reported 2026-06-13, fixed by emergency HF6) could in theory have allowed a negative-amount output and inflation; the team says exploitation is unlikely and a full-history scan found none, and it proposes a 'lustration' supply-integrity process that is not adopted. The CoinGecko id 'beam' is the privacy coin; 'beam-2' is the unrelated gaming token. DefiLlama protocol 'beam' is also the gaming chain. */
  {
    id: 'beam',
    name: 'Beam',
    symbol: 'BEAM',
    pool: null,
    category: 'token',
    chains: ['Beam'],
    tech: ['mimblewimble', 'zk'],
    proofSystem: 'LelantusMW + Bulletproofs',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Hard forks; an emergency hard fork HF6 activated at block 3,928,666 in mid-2026 (Beam disclosure, 2026-07-01).',
    status: 'live',
    why: "Beam's LelantusMW and Bulletproofs run on secp256k1 with no pairing-based proof, so neither BN254 nor BLS12-381 secures funds or privacy.",
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'beam'
    },
    site: 'https://www.beam.mw/',
    x: 'beamprivacy',
    sources: [
      {
        label: 'Beam README',
        url: 'https://github.com/BeamMW/beam'
      },
      {
        label: 'Beam core/ecc_native.h',
        url: 'https://github.com/BeamMW/beam/blob/master/core/ecc_native.h'
      },
      {
        label: 'Beam core/ecc.h',
        url: 'https://github.com/BeamMW/beam/blob/master/core/ecc.h'
      },
      {
        label: 'Beam: Hardfork Six disclosure (Bulletproofs transcript flaw), 2026-07-01',
        url: 'https://beam.mw/blog/news/hardfork-six'
      },
      {
        label: 'Beam release beam-7.5.14493',
        url: 'https://github.com/BeamMW/beam/releases/tag/beam-7.5.14493'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Mimblewimble (Grin-derived) with Pedersen commitments and range proofs via the mwc_secp256k1zkp crate on secp256k1; Cuckoo Cycle proof of work. Range proofs are not named in MWC's README; Bulletproofs is assumed from the Grin lineage and the secp256k1-zkp crate (not directly confirmed). The 7.0.0 release says it passed a code audit and 7.1.0 says it addresses further audit findings (release notes only; audit reports not read). */
  {
    id: 'mimblewimblecoin',
    name: 'MimbleWimbleCoin',
    symbol: 'MWC',
    pool: null,
    category: 'token',
    chains: ['MimbleWimbleCoin'],
    tech: ['mimblewimble'],
    proofSystem: 'Mimblewimble',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Consensus code defines hard-fork heights (as in Grin); mwc-node 7.0.0 (2026-07-31), 7.1.0 (2026-08-25) and 7.2.0 (2026-11-19) were released.',
    status: 'live',
    why: 'MWC is a Grin-derived Mimblewimble chain whose commitments and range proofs come from the secp256k1-zkp library, with no pairing-based proof, so neither BN254 nor BLS12-381 secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'coingecko-mcap',
      id: 'mimblewimblecoin'
    },
    site: 'https://www.mwc.mw/',
    x: 'M_W_Coin',
    sources: [
      {
        label: 'mwc-node README',
        url: 'https://github.com/mwcproject/mwc-node'
      },
      {
        label: 'mwc-node Cargo.toml',
        url: 'https://github.com/mwcproject/mwc-node/blob/master/Cargo.toml'
      },
      {
        label: 'mwc-node consensus.rs',
        url: 'https://github.com/mwcproject/mwc-node/blob/master/core/src/consensus.rs'
      },
      {
        label: 'mwc-node releases 7.0.0 to 7.2.0',
        url: 'https://github.com/mwcproject/mwc-node/releases'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Mimblewimble extension block: Pedersen commitments, Bulletproofs range proofs and Schnorr signatures via secp256k1-zkp (libmw). Non-curve incident, per a secondary KuCoin summary of Litecoin's postmortem (the primary litecoin.com page returned 403 and was not read): in March 2026 MWEB inputs were not fully revalidated at block connection, allowing an inflated peg-out of 85,034 LTC that was recovered, and in April a 13-block invalid chain was reorganised; Litecoin Core 0.21.5.4 is linked to the April edge case. The article does not say MWEB's cryptography or privacy was affected. The curve classification rests on the libmw source and the LIPs, which do not name secp256k1 in text but include secp256k1-zkp.h. */
  {
    id: 'litecoin-mweb',
    name: 'Litecoin — MWEB',
    symbol: 'LTC',
    pool: 'MWEB',
    category: 'pool',
    chains: ['Litecoin'],
    tech: ['mimblewimble'],
    proofSystem: 'Mimblewimble (MWEB)',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'MWEB was specified as a consensus soft fork (LIP-0002, LIP-0003); fixes ship in Litecoin Core releases (a 2026 validation fix is reported in 0.21.5.4).',
    status: 'live',
    why: 'MWEB hides amounts with Pedersen commitments and Bulletproofs from secp256k1-zkp, with no pairing-based proof, so neither BN254 nor BLS12-381 secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'Litecoin has optional privacy and the dashboard has no method for MWEB yet. Public candidate: SoChain daily series https://sochain.com/api/v3/charts/LTC/mweb_pool/day?from=<unix> in LTC (475,336 on 2026-12-06 and 478,537 on 2026-12-07, about 0.61% of the 77.9M CoinGecko circulating supply); multiply by the CoinGecko litecoin price. crypto.news cites the same SoChain series for its November 2026 figures.'
    },
    site: 'https://litecoin.org',
    x: 'LTCFoundation',
    sources: [
      {
        label: 'Litecoin libmw source tree',
        url: 'https://github.com/litecoin-project/litecoin/tree/master/src/libmw'
      },
      {
        label: 'LIP-0003: MimbleWimble via Extension Blocks',
        url: 'https://github.com/litecoin-project/lips/blob/master/lip-0003.mediawiki'
      },
      {
        label: 'LIP-0002: Extension Blocks',
        url: 'https://github.com/litecoin-project/lips/blob/master/lip-0002.mediawiki'
      },
      {
        label: 'SoChain MWEB pool chart API',
        url: 'https://sochain.com/api/v3/charts/LTC/mweb_pool/day?from=1788825600'
      },
      {
        label: 'KuCoin News: Litecoin addresses MWEB bug causing 85,000 LTC inflation (second…',
        url: 'https://www.kucoin.com/news/flash/litecoin-addresses-mweb-bug-causing-85-000-ltc-inflation'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: None: denominated CoinJoin mixing coordinated by masternodes; standard secp256k1 ECDSA transactions. Dash uses BLS12-381 for masternode (operator) signatures, including the signatures on CoinJoin queue (dsq) and broadcast messages; per the dashboard rules that is not exposure by itself because it authenticates coordination messages and does not secure funds or mixing privacy. The ESORICS 2021 abstract says over 40% of Dash private transactions can be de-anonymized depending on assumptions, which is a privacy-strength caveat unrelated to curves. For the shielded pool on Dash Platform see the row dash-shielded. */
  {
    id: 'dash-coinjoin',
    name: 'Dash — CoinJoin',
    symbol: 'DASH',
    pool: 'CoinJoin (PrivateSend)',
    category: 'token',
    chains: ['Dash'],
    tech: ['coinjoin'],
    proofSystem: 'CoinJoin',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Dash Core ships consensus upgrades (e.g. the v24 hard fork in the v24.0.5 release notes).',
    status: 'live',
    why: 'CoinJoin mixes denominated secp256k1 ECDSA outputs with no zero-knowledge proof, so funds and privacy do not depend on a pairing curve; masternode BLS12-381 signatures only authenticate the mixing queue messages.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Dash has optional privacy; no public source for the CoinJoin-mixed DASH balance was found. The ESORICS 2021 paper 'CoinJoin in the Wild: An Empirical Analysis in Dash' analyses mixing on-chain and could guide an estimate, but it is not a data feed."
    },
    site: 'https://www.dash.org',
    x: 'dashpay',
    sources: [
      {
        label: 'Dash Core coinjoin.cpp',
        url: 'https://github.com/dashpay/dash/blob/master/src/coinjoin/coinjoin.cpp'
      },
      {
        label: 'Dash Core bls.h',
        url: 'https://github.com/dashpay/dash/blob/master/src/bls/bls.h'
      },
      {
        label: 'Dash Core key.cpp',
        url: 'https://github.com/dashpay/dash/blob/master/src/key.cpp'
      },
      {
        label: 'Dash Core coinjoin.h',
        url: 'https://github.com/dashpay/dash/blob/master/src/coinjoin/coinjoin.h'
      },
      {
        label: 'CoinJoin in the Wild: An Empirical Analysis in Dash',
        url: 'https://aminer.org/pub/6162cd2091e01128aa260a44/coinjoin-in-the-wild-an-empirical-analysis-in-dash'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. Counted because the dashboard values privacy coins at full market cap (the user's call on 2026-12-07); the transparent supply is public, not private. */
  {
    id: 'zcash-transparent',
    name: 'Zcash — Transparent',
    symbol: 'ZEC',
    pool: 'Transparent addresses',
    category: 'token',
    chains: ['Zcash'],
    tech: [],
    proofSystem: 'ECDSA, no proof',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote: 'Holders can move funds into a shielded pool at any time.',
    status: 'live',
    why: 'Transparent ZEC is held like Bitcoin, behind secp256k1 ECDSA signatures; it is public, and neither BN254 nor BLS12-381 secures it.',
    mitigation: null,
    valuation: {
      method: 'zecstats',
      pool: 'transparent'
    },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [
      {
        label: 'Zcash protocol specification',
        url: 'https://zips.z.cash/protocol/protocol.pdf'
      },
      {
        label: 'ZecStats: Zcash value pools',
        url: 'https://zecstats.org/shielded'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. Part of ZEC's circulating supply as CoinGecko counts it, so it is included for the full market cap. */
  {
    id: 'zcash-lockbox',
    name: 'Zcash — Lockbox',
    symbol: 'ZEC',
    pool: 'Development fund lockbox',
    category: 'token',
    chains: ['Zcash'],
    tech: [],
    proofSystem: 'Held by consensus',
    curves: ['other'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote: 'Released only by a future network upgrade.',
    status: 'live',
    why: 'ZEC set aside by consensus for future development funding; no key or proof can spend it until a network upgrade releases it.',
    mitigation: null,
    valuation: {
      method: 'zecstats',
      pool: 'lockbox'
    },
    site: 'https://z.cash',
    x: 'zcash',
    sources: [
      {
        label: 'ZIP 2001: Lockbox funding streams',
        url: 'https://zips.z.cash/zip-2001'
      },
      {
        label: 'ZecStats: Zcash value pools',
        url: 'https://zecstats.org/shielded'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom, per-circuit trusted setup). EF names Tornado Cash and advises withdrawing calmly over the coming weeks. ETHBEAT: five extra ETH pools (0.01/0.03/0.3/3/30) were deployed by an EOA on 2026-10-15 outside governance and reuse the same verifier. ETHBEAT also says an elliptic-curve break could hurt privacy (Pedersen hash on an unnamed curve, note backups, 64-bit prover blinding in the Node CLI); whether a BN254-specific break reaches those is not established, so privacy exposure is null. Tornado Nova (Gnosis) was not reviewed. OFAC delisted the project on 2025-03-21 (ETHBEAT). */
  {
    id: 'tornado-cash',
    name: 'Tornado Cash',
    symbol: 'TORN',
    pool: 'Classic pools',
    category: 'defi',
    chains: [
      'Ethereum',
      'BNB Chain',
      'Arbitrum',
      'Gnosis',
      'Avalanche',
      'Polygon',
      'Optimism',
      'Ethereum Classic'
    ],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote:
      'Each pool takes its verifier as an immutable constructor argument and ETHBEAT says the DAO cannot upgrade the pools, so a BN254 break cannot be patched in place.',
    status: 'live',
    why: 'Withdrawals are authorised by Groth16 proofs checked on the alt_bn128 (BN254) precompiles, so pool funds are only as safe as BN254 pairing soundness and the setup.',
    mitigation: 'migration-required',
    valuation: {
      method: 'defillama',
      slug: 'tornado-cash'
    },
    site: 'https://tornadocash.eth.limo/',
    x: 'TornadoCash',
    sources: [
      {
        label: 'Ethereum Foundation: security warning about BN254',
        url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
      },
      {
        label: 'tornado-core Tornado.sol',
        url: 'https://github.com/tornadocash/tornado-core/blob/master/contracts/Tornado.sol'
      },
      {
        label: 'tornado-core Verifier.sol',
        url: 'https://github.com/tornadocash/tornado-core/blob/master/contracts/Verifier.sol'
      },
      {
        label: 'Deployed pool verifier 0xce17...557A',
        url: 'https://etherscan.io/address/0xce172ce1f20ec0b3728c9965470eaf994a03557a'
      },
      {
        label: 'ETHBEAT (L2BEAT) privacy review: Tornado Cash',
        url: 'https://ethbeat.org/privacy/projects/tornado-cash'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom/snarkjs, one circuit per input/output shape). EF names RAILGUN. ETHBEAT says an EC break would expose viewing keys (privacy, not funds); its circuit counts (54 vs 91) are unreconciled and it flags an unsponsored proposal 33 (2026-11-26) as malicious. A Base deployment (0x0047...cF25) exists but was still waiting for verification keys to be initialised by a 2026-08-21 proposal per ETHBEAT, so chains follow DefiLlama. The railgun contributors statement is quoted from a post and not independently verified. */
  {
    id: 'railgun',
    name: 'RAILGUN',
    symbol: 'RAIL',
    pool: null,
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
      'RAIL governance (Delegator) can replace verification keys (Verifier.setVerificationKey is onlyOwner) and upgrade the proxied core contract; ETHBEAT is unclear whether a 7-day delay applies.',
    status: 'live',
    why: 'Every shielded spend or unshield is a Groth16 proof verified on the alt_bn128 precompiles inside the RailgunSmartWallet, so funds rely on BN254 soundness.',
    mitigation: 'upgrade-planned',
    valuation: {
      method: 'defillama',
      slug: 'railgun'
    },
    site: 'https://railgun.org',
    x: 'RAILGUN_Project',
    sources: [
      {
        label: 'Ethereum Foundation: security warning about BN254',
        url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
      },
      {
        label: 'Railgun contracts Snark.sol',
        url: 'https://github.com/Railgun-Privacy/contract/blob/HEAD/contracts/logic/Snark.sol'
      },
      {
        label: 'Railgun contracts Verifier.sol',
        url: 'https://github.com/Railgun-Privacy/contract/blob/HEAD/contracts/logic/Verifier.sol'
      },
      {
        label: 'Railgun contracts VkeySetter.sol',
        url: 'https://github.com/Railgun-Privacy/contract/blob/HEAD/contracts/governance/VkeySetter.sol'
      },
      {
        label: 'RailgunSmartWallet proxy on Ethereum',
        url: 'https://etherscan.io/address/0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9'
      },
      {
        label: 'ETHBEAT (L2BEAT) privacy review: Railgun',
        url: 'https://ethbeat.org/privacy/projects/railgun'
      },
      {
        label: 'RAILGUN contributors on BN254 (X, 2026-12-06): no proven attack, staking upgr…',
        url: 'https://x.com/RAILGUN_Project/status/2129601273343402406'
      }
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
  /* confidence: high. proof system: Groth16 (circom/snarkjs; withdrawal and ragequit circuits). EF names Privacy Pools. ETHBEAT documents only Ethereum addresses; DefiLlama also lists Arbitrum and Optimism, where the Entrypoint is not at the Ethereum address (not checked further). Trusted setup rated yellow by ETHBEAT (PPoT ppot_0080 phase 1, 514/513 phase-2 contributions). Same proof system as v2 but kept as a separate row because upgradeability differs. The product X account is 0xprivacypools; DefiLlama lists the company account 0xbowio. */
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
    privacyExposure: null,
    upgradeable: 'partial',
    upgradeNote:
      'Pools and verifiers are immutable; only the Entrypoint (UUPS proxy) is upgradeable, by a 2-of-4 multisig with no delay.',
    status: 'live',
    why: 'Private withdrawals and the public ragequit exit are both Groth16 proofs checked by immutable verifier contracts over BN254, so pool funds rely on BN254 soundness.',
    mitigation: 'investigating',
    valuation: {
      method: 'defillama',
      slug: 'privacy-pools-v1'
    },
    site: 'https://privacypools.com',
    x: '0xprivacypools',
    sources: [
      {
        label: 'Ethereum Foundation: security warning about BN254',
        url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
      },
      {
        label: 'privacy-pools-core circuit config',
        url: 'https://github.com/0xbow-io/privacy-pools-core/blob/HEAD/packages/circuits/circomkit.json'
      },
      {
        label: 'privacy-pools-core State.sol',
        url: 'https://github.com/0xbow-io/privacy-pools-core/blob/HEAD/packages/contracts/src/contracts/State.sol'
      },
      {
        label: 'privacy-pools-core Entrypoint.sol',
        url: 'https://github.com/0xbow-io/privacy-pools-core/blob/HEAD/packages/contracts/src/contracts/Entrypoint.sol'
      },
      {
        label: 'WithdrawalVerifier on Ethereum',
        url: 'https://etherscan.io/address/0x022891F938Ae7fDC8Ab9Ead0FBf50aBA8C897D6d'
      },
      {
        label: 'RagequitVerifier on Ethereum',
        url: 'https://etherscan.io/address/0xa45ACa8604a73D80C551fAad6355A5c3A5565eC6'
      },
      {
        label: 'ETHBEAT (L2BEAT) privacy review: Privacy Pools v1',
        url: 'https://ethbeat.org/privacy/projects/privacy-pools'
      }
    ],
    posts: [
      {
        url: 'https://x.com/0xprivacypools/status/2129629164882006054',
        stance: 'affected'
      },
      {
        url: 'https://x.com/0xprivacypools/status/2129629170187575508',
        stance: 'mitigation-planned'
      }
    ],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom/snarkjs; 27 circuits: deposit, ragequit, transact NxM). Docs list three production chains (Ethereum, BNB Chain, Citrea; contracts live 2026-09-01); DefiLlama and Bankless report seven. I confirmed the PoolVault proxy at the same address on Ethereum, Base, Arbitrum, Optimism and BNB Chain by RPC; Citrea and Robinhood Chain were not checked. The 2026-09 audit lists a residual: on Arbitrum and Base a single EOA held all admin roles including upgrader. EF names Privacy Pools. Viewing keys use Curve25519 (SDK), so encryption is not BN254. */
  {
    id: 'privacy-pools-v2',
    name: 'Privacy Pools v2',
    symbol: null,
    pool: 'v2',
    category: 'defi',
    chains: ['Ethereum', 'Base', 'BNB Chain', 'Optimism', 'Arbitrum', 'Citrea', 'Robinhood Chain'],
    tech: ['zk', 'stealth-address'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'UPGRADER_ROLE can swap any verifier on the PoolVault without a contract upgrade and can UUPS-upgrade every contract; docs say the slow governance tier is intended to be timelocked but do not show who holds the role.',
    status: 'live',
    why: 'Deposits, private transfers, withdrawals and ragequit are all Groth16 proofs verified on-chain over BN254; anyone who can forge a proof (broken setup or curve) could mint or spend notes.',
    mitigation: 'upgrade-planned',
    valuation: {
      method: 'defillama',
      slug: 'privacy-pools-v2'
    },
    site: 'https://privacypools.com',
    x: '0xprivacypools',
    sources: [
      {
        label: 'Ethereum Foundation: security warning about BN254',
        url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
      },
      {
        label: 'Privacy Pools v2 docs: threat model',
        url: 'https://docs.privacypools.com/introduction/threat-model'
      },
      {
        label: 'Privacy Pools v2 docs: v1 vs v2',
        url: 'https://docs.privacypools.com/introduction/v1-vs-v2'
      },
      {
        label: 'Privacy Pools v2 docs: AccessRouter and roles',
        url: 'https://docs.privacypools.com/protocol/contracts/access-control'
      },
      {
        label: 'Privacy Pools v2 docs: deployments',
        url: 'https://docs.privacypools.com/deployments/index'
      },
      {
        label: 'v2 monorepo CEREMONY.md',
        url: 'https://github.com/0xbow-io/privacy-pools-v2-monorepo/blob/HEAD/packages/circuits/CEREMONY.md'
      },
      {
        label: 'v2 audit report',
        url: 'https://github.com/0xbow-io/privacy-pools-v2-monorepo/blob/HEAD/audits/2026-09-consensys-diligence.md'
      },
      {
        label: 'transact_5x5 verifier on Ethereum',
        url: 'https://etherscan.io/address/0x20D183F61B7a0A0c502d136149a827C811750272'
      },
      {
        label: 'PoolVault UUPS proxy',
        url: 'https://etherscan.io/address/0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed'
      }
    ],
    posts: [
      {
        url: 'https://x.com/0xprivacypools/status/2129629164882006054',
        stance: 'affected'
      },
      {
        url: 'https://x.com/0xprivacypools/status/2129629170187575508',
        stance: 'mitigation-planned'
      }
    ],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom/snarkjs; groth16-solana on Solana). One row for Solana and EVM because both use the same circom circuits and snarkjs Groth16 over BN254. On EVM I confirmed the Base EtherPool proxy and its Verifier2 by RPC; the README also lists a Base USDC pool and an Ethereum ETH pool (0x77A1...0dD0), and deploy scripts for BNB Chain, which were not checked. */
  {
    id: 'privacy-cash',
    name: 'Privacy Cash',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Solana', 'Base', 'Ethereum', 'Robinhood Chain', 'BNB Chain'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'The Solana program is upgradeable (upgrade authority is a multisig per the README, read from mainnet RPC) and the EVM pools are UUPS proxies with an admin-gated upgrade.',
    status: 'live',
    why: 'Withdrawals are Groth16 proofs verified through Solana alt_bn128 syscalls (and the BN254 precompiles on the EVM deployments), so funds rely on BN254 soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'privacy-cash'
    },
    site: 'https://privacycash.org',
    x: 'theprivacycash',
    sources: [
      {
        label: 'privacy-cash Solana program groth16.rs',
        url: 'https://github.com/Privacy-Cash/privacy-cash/blob/HEAD/anchor/programs/zkcash/src/groth16.rs'
      },
      {
        label: 'privacy-cash README',
        url: 'https://github.com/Privacy-Cash/privacy-cash/blob/HEAD/README.md'
      },
      {
        label: 'Solana mainnet program 9fhQ...QyQD',
        url: 'https://solscan.io/account/9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD'
      },
      {
        label: 'privacy-cash-core-evm',
        url: 'https://github.com/Privacy-Cash/privacy-cash-core-evm'
      },
      {
        label: 'Base EtherPool proxy',
        url: 'https://basescan.org/address/0x7F673790C08Ddf27c0Aa6fa9526CCC8dAaB081Ec'
      },
      {
        label: 'Base Verifier2',
        url: 'https://basescan.org/address/0x8707551c52F390a262ad796fAb8D2477D56dABD0'
      },
      {
        label: 'Solana program audits',
        url: 'https://github.com/Privacy-Cash/privacy-cash/tree/HEAD/audits'
      },
      {
        label: 'EVM audits',
        url: 'https://github.com/Privacy-Cash/privacy-cash-core-evm/tree/HEAD/audits'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (gnark; per-circuit setup, round 3 keys 2026-09-23). ETHBEAT: privacy rests on the operator TEE (the enclave can read every transfer) and the round-3 setup is rated red; the admin multisig can swap verifiers instantly. DefiLlama lists Base, Optimism and Soneium; ETHBEAT lists Base, Ink, OP Mainnet and Soneium and only gives Base addresses. I read two Base verifiers and the proxy by RPC (BN254 scalar field in bytecode, EIP-1967 proxy); Optimism and Soneium deployments were not checked. */
  {
    id: 'privacy-boost',
    name: 'Privacy Boost',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Base', 'Optimism', 'Soneium'],
    tech: ['zk', 'tee'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'A 3-of-4 AdminMultisig can upgrade the proxies and swap verifiers and keys with no timelock (ETHBEAT); the verifier base contract is Ownable2Step.',
    status: 'live',
    why: 'All five verifier contracts are Groth16 over BN254 (README: "Groth16/BN254"), so epochs, deposits and forced withdrawals are only valid if BN254 proofs verify.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'privacy-boost'
    },
    site: 'https://www.privacyboost.io/',
    x: 'PrivacyBoost',
    sources: [
      {
        label: 'privacy-boost-protocol README',
        url: 'https://github.com/sunnyside-io/privacy-boost-protocol/blob/HEAD/README.md'
      },
      {
        label: 'Groth16Verifier.sol',
        url: 'https://github.com/sunnyside-io/privacy-boost-protocol/blob/HEAD/contracts/src/verifier/Groth16Verifier.sol'
      },
      {
        label: 'OpenZeppelin audits 2026-03, 2026-05, 2026-09',
        url: 'https://github.com/sunnyside-io/privacy-boost-protocol/tree/HEAD/audits'
      },
      {
        label: 'Groth16EpochVerifier on Base',
        url: 'https://basescan.org/address/0xB144eb785E2CCe17681395Cd475093C01AEeb11e'
      },
      {
        label: 'PrivacyBoost proxy on Base',
        url: 'https://basescan.org/address/0x71A0fD3C76E3E937d8275A3cb6a467b70123bD40'
      },
      {
        label: 'ETHBEAT (L2BEAT) privacy review: Privacy Boost',
        url: 'https://ethbeat.org/privacy/projects/privacy-boost'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom/snarkjs; per-circuit setup). ETHBEAT rates the setup red (one unnamed phase-2 contributor per circuit) and says the operator enclave (Google Confidential Space) receives the nullifying key by default, so privacy also rests on Hinkal. Baby Jubjub (twisted Edwards over the BN254 scalar field) and Curve25519 keys are used for stealth addresses, signing and note encryption; these were not assessed against the EF warning, so privacy exposure is null. I read one EVM verifier (1x2x1) and the pool owner by RPC; the other verifiers and the Solana verifying keys were not read. */
  {
    id: 'hinkal',
    name: 'Hinkal',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: [
      'Arbitrum',
      'Ethereum',
      'Base',
      'Robinhood Chain',
      'Solana',
      'Polygon',
      'BNB Chain',
      'Optimism',
      'Tron',
      'Tempo',
      'Arc'
    ],
    tech: ['zk', 'stealth-address', 'tee'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'The EVM pool cannot be upgraded but its 2/3 Safe can add or swap verifiers after a 6-hour timelock (ETHBEAT); the Solana program is upgradeable by authority wP2xqX...L4Z (not checked whether it is a multisig).',
    status: 'live',
    why: 'Spends on EVM chains and Solana are authorised by Groth16 proofs over BN254 (docs: "Groth16 over the BN254 field"; Solana verifies with groth16-solana), so funds rely on BN254 soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'hinkal'
    },
    site: 'https://hinkal.pro',
    x: 'hinkal_protocol',
    sources: [
      {
        label: 'Hinkal docs: algebraic primitives',
        url: 'https://hinkal-team.gitbook.io/hinkal/protocol/setup/cryptographic-primitives'
      },
      {
        label: 'Hinkal docs: Solana program logic',
        url: 'https://hinkal-team.gitbook.io/hinkal/protocol/solana-program/program-logic'
      },
      {
        label: 'Hinkal docs: security audits',
        url: 'https://hinkal-team.gitbook.io/hinkal/security-and-compliance/security-audits'
      },
      {
        label: 'Hinkal pool on Ethereum (same address on most EVM chains per docs; owner() is…',
        url: 'https://etherscan.io/address/0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4'
      },
      {
        label: 'Hinkal 1x2x1 Groth16 verifier on Ethereum',
        url: 'https://etherscan.io/address/0x2cd65aC8E4bF2Ac3d21fDb0b9330CF6233b1Ca4d'
      },
      {
        label: 'Hinkal Solana program',
        url: 'https://solscan.io/account/8LLNFE62Lr9rJLvmPsTsFttrcmwYrEykZwvpyYDW4Nc2'
      },
      {
        label: 'ETHBEAT (L2BEAT) privacy review: Hinkal',
        url: 'https://ethbeat.org/privacy/projects/hinkal'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: UltraHonk (Aztec Barretenberg verifiers, Noir circuits). Verified by RPC and Blockscout source on Ethereum; the same proxy address also exists on Base, BNB Chain, Arbitrum and Avalanche. Solana (about $30K of DefiLlama TVL), Robinhood Chain and Monad were not checked and the docs list only Ethereum and Base, so a different proof system on Solana is possible. Docs state Nullmask can see users history. DefiLlama lists no audits. The Barretenberg native verifier advisory GHSA-2hc8-mq24-76v2 (2026-10-08, per ETHBEAT) concerns the native verifier, not these Solidity verifiers. */
  {
    id: 'nullmask',
    name: 'Nullmask',
    symbol: 'MASK',
    pool: null,
    category: 'defi',
    chains: [
      'Ethereum',
      'Solana',
      'BNB Chain',
      'Base',
      'Robinhood Chain',
      'Arbitrum',
      'Avalanche',
      'Monad'
    ],
    tech: ['zk'],
    proofSystem: 'UltraHonk',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'The pool is a UUPS proxy whose upgrades go through an upgradeController contract, and an admin can call setVerifiers to replace the transfer, withdrawal and swap verifiers.',
    status: 'live',
    why: 'The pool contract only moves funds if UltraHonk proofs (Barretenberg Solidity verifiers using the BN254 precompiles) verify, so funds rely on BN254 soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'nullmask'
    },
    site: 'https://nullmask.io',
    x: 'NullMaskio',
    sources: [
      {
        label: 'Nullmask docs: networks and addresses',
        url: 'https://nullmask.io/docs/networks'
      },
      {
        label: 'Nullmask docs: what stays private',
        url: 'https://nullmask.io/docs/privacy'
      },
      {
        label: 'Pool proxy 0xd64E...91c6 on Ethereum',
        url: 'https://eth.blockscout.com/address/0xd64EF1417EB047ed0b54736a5a41F01178C391c6'
      },
      {
        label: 'Nullmask implementation',
        url: 'https://eth.blockscout.com/address/0x8b5E7C7399A1b4C15D2ae9ee3cffF40a2468797b'
      },
      {
        label: 'ShieldedTransferVerifier',
        url: 'https://eth.blockscout.com/address/0x56eefc4fd0b1464d4a17bb95d6d2d6fefdea477c'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 (circom/snarkjs; JoinSplit, SubtreeUpdate, CanonAddrSigCheck). Kept as bn254 because remaining funds (DefiLlama about $48K) are still withdrawn via the Teller contract and its Groth16 verifiers; that the ejector spends via JoinSplit proofs is inferred (its README shows an artifacts/joinsplit folder but never mentions proofs). Nocturne Labs announced the v1 shutdown on 2024-01-22 and wound down the company on 2024-06-05. Website still shows "v1 is live" (stale). I did not locate or read the mainnet Teller address by RPC. */
  {
    id: 'nocturne',
    name: 'Nocturne',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote:
      'Upgradeable proxy contracts; the current admin and any way to replace the verifier are not confirmed.',
    status: 'sunset',
    why: 'Nocturne spends were Groth16 JoinSplit proofs over BN254; the protocol is shut down, but the remaining funds still leave through those verifiers.',
    mitigation: 'migration-required',
    valuation: {
      method: 'defillama',
      slug: 'nocturne'
    },
    site: 'https://nocturne.xyz/',
    x: 'nocturne_xyz',
    sources: [
      {
        label: 'nocturne protocol repo: circuit-artifacts vkeys',
        url: 'https://github.com/nocturne-xyz/protocol/tree/HEAD/circuit-artifacts'
      },
      {
        label: 'nocturne protocol JoinSplitVerifier.sol',
        url: 'https://github.com/nocturne-xyz/protocol/blob/HEAD/packages/contracts/contracts/JoinSplitVerifier.sol'
      },
      {
        label: 'Nocturne V1 trusted setup record',
        url: 'https://github.com/nocturne-xyz/v1-trusted-setup'
      },
      {
        label: 'nocturne-ejector-cli',
        url: 'https://github.com/nocturne-xyz/nocturne-ejector-cli'
      },
      {
        label: 'Cointelegraph: Nocturne Labs winding down (2024-06-06), withdrawals self-serv…',
        url: 'https://cointelegraph.com/news/vitalik-buterin-nocturne-labs-shuts-down'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 (Fawkes-Crypto/bellman; params from an internal ceremony 2026-06-22). A critical double-spend flaw in one circuit (found 2026-06-05, a circuit bug rather than a curve break) led to the deprecation; withdrawal claims are recorded on-chain and processed manually within 1-2 weeks. I did not verify from code that the withdraw-only contract still checks BN254 proofs on the claim path, so confidence is medium. Docs also mark the Polygon USDC pool (sunset 2025-01-31) and Tron USDT pool (sunset 2024-10-29) as sunset earlier. */
  {
    id: 'zkbob',
    name: 'zkBob',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Polygon', 'Optimism', 'Tron'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'Pools are EIP-1967 proxies upgraded through the governance multisig behind a timelock (the 2026-07-05 upgrade ran this way); verifiers are immutables inside each implementation.',
    status: 'sunset',
    why: 'zkBob pool transfers and tree updates are Groth16 proofs over BN254 (verifier source with alt_bn128 PRIME_Q); all pools are deprecated and withdraw-only since 2026-07-06, so remaining funds still sit behind those verifiers.',
    mitigation: 'migration-required',
    valuation: {
      method: 'defillama',
      slug: 'zkbob'
    },
    site: 'https://app.zkbob.com',
    x: 'zkBob_',
    sources: [
      {
        label: 'zkBob docs: vulnerability post-mortem',
        url: 'https://github.com/zkBob/docs/blob/HEAD/zkbob-overview/vulnerability-post-mortem.md'
      },
      {
        label: 'zkbob-contracts ZkBobPool.sol',
        url: 'https://github.com/zkBob/zkbob-contracts/blob/HEAD/src/zkbob/ZkBobPool.sol'
      },
      {
        label: 'zkbob-contracts prodV2 TransferVerifier.sol',
        url: 'https://github.com/zkBob/zkbob-contracts/blob/HEAD/src/zkbob/verifiers/prodV2/TransferVerifier.sol'
      },
      {
        label: 'zkBob docs: verifier contracts',
        url: 'https://github.com/zkBob/docs/blob/HEAD/implementation/contracts-and-circuits/verifier-contracts.md'
      },
      {
        label: 'zkBob phase2-bn254',
        url: 'https://github.com/zkBob/phase2-bn254'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: UltraHonk (Noir/Barretenberg, recursively aggregated); earlier Halo2 with KZG. "frozen" here means the halted network with no user exit that bypasses operators (ETHBEAT) and a drained escrow, not a BN254 finding. DefiLlama hallmarks record the Polygon-to-Ethereum migration (2026-02-17) and the exploit. Payy posted its post-mortem on X on 2026-09-29 (per SpendNode); I did not read it. If the rollup is restarted, withdrawals would again depend on the BN254 Honk verifier. */
  {
    id: 'payy',
    name: 'Payy',
    symbol: null,
    pool: 'Ethereum rollup',
    category: 'network',
    chains: ['Ethereum', 'Polygon'],
    tech: ['zk'],
    proofSystem: 'UltraHonk',
    curves: ['bn254'],
    risk: 'frozen',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'A 2-of-4 PayyMultisig controls the ProxyAdmin and RollupV1 and can upgrade or replace verifiers and override the root with no delay (ETHBEAT).',
    status: 'sunset',
    why: 'Payy verified recursive UltraHonk proofs over BN254 on Ethereum; on 2026-09-24 about $1.9M USDC was drained through an accepted invalid burn proof (a verifier/proving-system flaw, not a curve break) and the network has been halted since with about $0.7K left.',
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'payy'
    },
    site: 'https://payy.network',
    x: 'payy_link',
    sources: [
      {
        label: 'ETHBEAT (L2BEAT) Payy page: exploited and halted, Honk verifier, multisig powers',
        url: 'https://ethbeat.org/layer2s/projects/payy'
      },
      {
        label: 'SpendNode: Payy post-mortem summary',
        url: 'https://www.spendnode.io/blog/payy-post-mortem-noir-verifier-flaw-1-9m-usdc-september-2026/'
      },
      {
        label: 'polybase/payy repo: Noir circuits, Honk verifiers, RollupV1',
        url: 'https://github.com/polybase/payy'
      },
      {
        label: 'Payy whitepaper: Halo2 with KZG on BN256',
        url: 'https://github.com/polybase/payy/blob/HEAD/docs/whitepaper/07_zk_proofs.md'
      },
      {
        label: 'Payy HonkVerifier agg_final on Ethereum',
        url: 'https://etherscan.io/address/0x14DACD534ddc676601B27f41Eb541a7951524a2F'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 (Tornado Cash fork). Cyclone domains (cyclone.xyz, docs.cyclone.xyz) no longer resolve and DefiLlama marks the URL dead; the docs were read from the Wayback Machine. By RPC the Ethereum, BNB Chain and Polygon listed pools hold nothing, while the IoTeX Biscuit pool (50,000 IOTX denomination) holds 150,000 IOTX behind a BN254 verifier (about $10K of DefiLlama IoTeX TVL). The 3-pool IoTeX verifier is 0x1ce2...10fb. No shutdown announcement was found, so status is unknown. */
  {
    id: 'cyclone',
    name: 'Cyclone',
    symbol: 'CYC',
    pool: null,
    category: 'defi',
    chains: ['IoTeX', 'Polygon', 'BNB Chain', 'Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote:
      'Pools expose a verifier() getter like Tornado Cash; whether it is immutable and who administers the contracts was not checked (source repo no longer reachable).',
    status: 'unknown',
    why: 'Cyclone anonymity pools use a Tornado-style Groth16 verifier (BN254 field primes found in the deployed bytecode on Ethereum, BNB Chain, Polygon and IoTeX), so remaining pool funds rely on BN254 soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'cyclone'
    },
    site: null,
    x: 'cycloneprotocol',
    sources: [
      {
        label: 'Cyclone docs (Wayback 2026-08-08): introduction, zkSNARKs based on tornado.cash',
        url: 'https://web.archive.org/web/20260808033202/https://docs.cyclone.xyz/'
      },
      {
        label: 'Cyclone docs (Wayback 2026-08-08): deployment addresses per chain',
        url: 'https://web.archive.org/web/20260808035857/https://docs.cyclone.xyz/deployment'
      },
      {
        label: 'Cyclone docs (Wayback 2026-07-13): audits by ChainShield and Slowmist',
        url: 'https://web.archive.org/web/20260713063922/https://docs.cyclone.xyz/audit'
      },
      {
        label: 'Cyclone Ethereum verifier 0x7C99...92D6',
        url: 'https://etherscan.io/address/0x7C994FB3a8C208C1750Df937d473040c604292D6'
      },
      {
        label: 'Tornado Cash Verifier.sol',
        url: 'https://github.com/tornadocash/tornado-core/blob/master/contracts/Verifier.sol'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 per docs (circuits and v1 verifier unpublished). Not classified as bn254 because the production pool contract in the public repo does not verify SNARK proofs and the v1 verifier/circuits could not be inspected; DefiLlama pool TVL is about $69 (most TVL is ZKP staking). Docs describe Mainnet Beta (Canary) on Polygon as the final test phase before full mainnet. No audit of a v1 verifier found (audits listed: v0.5 by 21 Analytics, ZKP token and vesting by CertiK). */
  {
    id: 'panther-protocol',
    name: 'Panther Protocol',
    symbol: 'ZKP',
    pool: null,
    category: 'defi',
    chains: ['Polygon', 'Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16 (per docs)',
    curves: ['bn254'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'The pool runs behind a proxy (repo deployments list PantherPoolV0_Proxy) and the contract comments say it is meant to be replaced by v1; the upgrade authority was not checked.',
    status: 'not-launched',
    why: 'Docs say Panther currently uses BN254 with Groth16, but the only public pool code (PantherPoolV0 on Polygon) has no zk spend path and the zk circuits are unpublished; the mainnet beta is a limited, capped tester release.',
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'panther-protocol'
    },
    site: 'https://www.pantherprotocol.io/',
    x: 'ZKPanther',
    sources: [
      {
        label: 'Panther docs: elliptic curves ("BN254 (the curve currently used by Panther)")',
        url: 'https://docs.pantherprotocol.io/docs/learn/cryptographic-primitives/elliptic-curves'
      },
      {
        label: 'Panther docs: Groth16',
        url: 'https://docs.pantherprotocol.io/docs/learn/cryptographic-primitives/zk-snarks/groth16'
      },
      {
        label: 'Panther docs: Mainnet Beta (Canary) release notes',
        url: 'https://docs.pantherprotocol.io/docs/changelog/overview-1/canary'
      },
      {
        label: 'panther-core README',
        url: 'https://github.com/pantherprotocol/panther-core/blob/HEAD/README.md'
      },
      {
        label: 'PantherPoolV0.sol',
        url: 'https://github.com/pantherprotocol/panther-core/blob/HEAD/contracts/contracts/protocol/PantherPoolV0.sol'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: PlonK (KZG) with MPC co-proving (mpc-jellyfish, SPDZ-style ark-mpc). BN254 is established from the contract source (BN254 Plonk verifier, solidity-bn254) and the v1 Base implementation bytecode (embeds the BN254 scalar field); the v2 verifier is a 9.5 KB contract that calls a linked library, so its curve is from source only. By RPC on 2026-12-07 all four darkpool proxies hold 0 USDC, WETH, WBTC or cbBTC and DefiLlama TVL is about $0, so funds at rest look negligible and exposure is design-level. A v1 withdraw CLI for the Base contract suggests v1 is being wound down. Private matching is opt-in per the docs. Audits: github.com/renegade-fi/renegade/tree/main/audits (listed by DefiLlama, not read). */
  {
    id: 'renegade',
    name: 'Renegade',
    symbol: null,
    pool: 'v1 and v2 darkpools',
    category: 'defi',
    chains: ['Base', 'Arbitrum'],
    tech: ['zk', 'mpc'],
    proofSystem: 'PlonK + MPC',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'Both darkpools are EIP-1967 proxies; the v2 contract is Ownable2Step and on Base owner() is an EOA (read by RPC), with verification keys held in a separate vkeys contract.',
    status: 'live',
    why: 'Renegade’s darkpools settle and move private balances only with PlonK proofs verified over BN254, so funds held in a darkpool rely on BN254.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'renegade'
    },
    site: 'https://renegade.fi',
    x: 'renegade_fi',
    sources: [
      {
        label: 'renegade-contracts README',
        url: 'https://github.com/renegade-fi/renegade-contracts/blob/HEAD/README.md'
      },
      {
        label: 'renegade-contracts VerifierCore.sol',
        url: 'https://github.com/renegade-fi/renegade-contracts/blob/HEAD/src/libraries/verifier/VerifierCore.sol'
      },
      {
        label: 'renegade-contracts DarkpoolV2.sol',
        url: 'https://github.com/renegade-fi/renegade-contracts/blob/HEAD/src/darkpool/v2/contracts/DarkpoolV2.sol'
      },
      {
        label: 'Renegade docs: v2 contract addresses',
        url: 'https://docs.renegade.fi/addresses-and-endpoints/v2'
      },
      {
        label: 'Renegade docs: v1 contract addresses',
        url: 'https://docs.renegade.fi/addresses-and-endpoints/v1'
      },
      {
        label: 'v1-withdraw-cli',
        url: 'https://github.com/renegade-fi/v1-withdraw-cli'
      },
      {
        label: 'Renegade v2 darkpool proxy on Base (EIP-1967; verifier() and vkeys() set; rea…',
        url: 'https://basescan.org/address/0x15d7cf277be6463f153dd0d4d73f92ad65e6348c'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: UltraHonk/KZG (Barretenberg; client-side CHONK proofs; Noir circuits), Ignition SRS. Review on purpose: BN254 is in the verification path (rollup_root verifier bytecode confirmed) but its real effect on fund safety is unproven. EpochProofLib is from the next branch and may not equal the deployed v6 code. No Aztec post found mentions BN254. Aztec Labs said funds on zk.money were already protected by the Oxide enclave (X, 2026-12-06). Grumpkin (the embedded curve) is listed as "other". */
  {
    id: 'aztec-network',
    name: 'Aztec Network',
    symbol: null,
    pool: null,
    category: 'network',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'UltraHonk',
    curves: ['bn254', 'other'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'partial',
    upgradeNote:
      'The v6 rollup contracts are immutable per ETHBEAT, but if Aztec governance makes another rollup canonical the portals can be frozen; the Alpha V5 proving system had a critical flaw (2026-07-27).',
    status: 'live',
    why: 'Aztec L2 state is finalised by UltraHonk epoch proofs (KZG over BN254, Ignition SRS) verified on Ethereum, but whether a BN254 break alone could move funds is unconfirmed because epoch proofs also need 2/3+ committee attestations (except escape-hatch epochs) and apps add their own safeguards.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'DefiLlama has no Aztec Network protocol or chain entry; only legacy aztec-connect and the zk.money app are listed'
    },
    site: 'https://aztec.network',
    x: 'aztecnetwork',
    sources: [
      {
        label: 'ETHBEAT zk-catalog: Barretenberg',
        url: 'https://ethbeat.org/zk-catalog/barretenberg'
      },
      {
        label: 'Aztec rollup v6 rollup_root verifier on Ethereum',
        url: 'https://etherscan.io/address/0x09ae3B0362bCce6E447ce4130c4963630b5a67db'
      },
      {
        label: 'aztec-packages EpochProofLib.sol',
        url: 'https://github.com/AztecProtocol/aztec-packages/blob/next/l1-contracts/src/core/libraries/rollup/EpochProofLib.sol'
      },
      {
        label: 'Aztec: Alpha V5 proving system vulnerability',
        url: 'https://aztec.network/blog/alpha-v5-proving-system-vulnerability'
      },
      {
        label: 'Aztec: Introducing Aztec Tierra (Alpha V6), live 2026-11-03',
        url: 'https://aztec.network/blog/introducing-aztec-tierra'
      },
      {
        label: 'Aztec: Accelerating Post-Quantum Aztec',
        url: 'https://aztec.network/blog/accelerating-post-quantum-aztec'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: PLONK (KZG over BN254; Verifier28x32), Ignition setup. "frozen" = shut down, immutable and drained; it is not an assessment of BN254. Per the sunset terms, exits went through the Aztec Connect Ejector (which would use the same BN254 PLONK verifier), but RPC balances of the RollupProcessor are about zero (0 ETH, 0 DAI; dust of weDAI and wewstETH) and DefiLlama TVL is 0. Root cause per SlowMist (via DEV Community): processRollup settled only numRealTxs transactions while the proof covered more public-input slots; ETHBEAT dates the exploit 2026-06-15 and about $2.3M. The Medium sunset post URL comes from search results and was not opened. The earlier Aztec 2.0 RollupProcessor (0x7379...) also holds 0. The Aztec Foundation says the product is unrelated to the network running today (per DEV Community). */
  {
    id: 'aztec-connect',
    name: 'Aztec Connect',
    symbol: null,
    pool: null,
    category: 'network',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'PLONK',
    curves: ['bn254'],
    risk: 'frozen',
    curveDependency: true,
    fundExposure: false,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote:
      'Aztec permanently gave up the owner and governance powers (May 2024) and ETHBEAT calls the rollup immutable; the proxy admin address is still listed.',
    status: 'sunset',
    why: 'Aztec Connect was a PLONK rollup verified on Ethereum over BN254 that was shut down in March 2024; its RollupProcessorV3 was drained of about $2.2M on 2026-06-14 by a settlement-boundary bug (not a curve break), so almost nothing is left to protect.',
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'aztec-connect'
    },
    site: 'https://aztec.network',
    x: 'aztecnetwork',
    sources: [
      {
        label: 'ETHBEAT (L2BEAT) Aztec Connect: archived, PLONK Verifier28x32, control given up',
        url: 'https://ethbeat.org/scaling/projects/aztecconnect'
      },
      {
        label: 'DEV Community: deprecated Aztec Connect contract drained of 2.19M',
        url: 'https://dev.to/mrtd/deprecated-aztec-connect-contract-drained-of-219m-three-years-after-shutdown-1mc1'
      },
      {
        label: 'The Defiant: Aztec Connect deprecated contract exploit, about $2.1M',
        url: 'https://thedefiant.io/news/hacks/aztec-connect-deprecated-contract-exploit-2-1m-zk-proof'
      },
      {
        label: 'Aztec Connect RollupProcessorV3 proxy on Ethereum',
        url: 'https://etherscan.io/address/0xFF1F2B4ADb9dF6FC8eAFecDcbF96A2B351680455'
      },
      {
        label: 'Aztec Connect Verifier28x32',
        url: 'https://etherscan.io/address/0xb7baa1420f88b7758e341c93463426a2b7651cfb'
      },
      {
        label: 'Sunsetting Aztec Connect',
        url: 'https://medium.com/aztec-protocol/sunsetting-aztec-connect-a786edce5cae'
      },
      {
        label: 'DefiLlama aztec-connect: sunset announced 2023-03-13, TVL 0',
        url: 'https://api.llama.fi/protocol/aztec-connect'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: UltraHonk (Barretenberg/Noir) plus an AWS Nitro enclave co-signature on every withdrawal. Review on purpose: BN254 proofs are one of two layers (proof plus Oxide/Nitro enclave); ETHBEAT says stealing escrow needs both to fail and that either failure breaks privacy. Per-action cap about 5,166 DAI and 100,000 DAI daily capacity (ETHBEAT); Unchained reported $2,500 per action and $50,000 per day at the 2026-09-29 relaunch. The v5 network was frozen after the 2026-07-27 proving-system flaw and refunded into v6 (2026-10-26). Aztec Labs said Oxide is being open-sourced (X, 2026-12-06). */
  {
    id: 'zk-money',
    name: 'zk.money',
    symbol: null,
    pool: 'Aztec v6',
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk', 'tee'],
    proofSystem: 'UltraHonk + enclave',
    curves: ['bn254'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'partial',
    upgradeNote:
      'Portals, enclave registry, payout contracts and refund verifier keys are immutable (ETHBEAT); the deployer EOA can still bless new deposit-address code, reassign names and add routing.',
    status: 'live',
    why: 'Escrowed funds leave the Ethereum portals only with an Aztec zk proof (UltraHonk, BN254) and a signature from an AWS Nitro enclave, so a BN254 proof forgery alone does not release funds; theft needs the enclave layer to fail too.',
    mitigation: 'partially-mitigated',
    valuation: {
      method: 'defillama',
      slug: 'zk.money'
    },
    site: 'https://zk.money',
    x: 'zk_money',
    sources: [
      {
        label: 'ETHBEAT (L2BEAT) privacy review: zk.money v6',
        url: 'https://ethbeat.org/privacy/projects/zkmoneyv6'
      },
      {
        label: 'Unchained: Aztec revives zk.money, transfers capped below $2,500, Oxide co-si…',
        url: 'https://unchainedcrypto.com/aztec-revives-its-private-payments-wallet-capping-every-transfer-below-2500/'
      },
      {
        label: 'DefiLlama zk-money adapter',
        url: 'https://raw.githubusercontent.com/DefiLlama/DefiLlama-Adapters/main/projects/zk-money/index.js'
      },
      {
        label: 'zk.money v6 ResolverVerifier on Ethereum',
        url: 'https://etherscan.io/address/0xE80d96eB67c620b0708E1949fd2a79fdACa553aE'
      },
      {
        label: 'ETHBEAT zk-catalog: Barretenberg',
        url: 'https://ethbeat.org/zk-catalog/barretenberg'
      }
    ],
    posts: [
      {
        url: 'https://x.com/AztecLabs_/status/2129661069895336125',
        stance: 'affected'
      }
    ],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 (JoinSplit, Exit) and Nova folding compressed to LegoGroth16 (Merge, Root); every send, withdrawal and merge also needs an AWS Nitro attester signature. Review on purpose: BN254 proofs are one of two required layers (proof plus attester), so theft needs the attester enclave to fail too; a compromised attester matters only together with a circuit bug (docs). The homepage counts activity since Feb 2026 but the launch post dates v2 mainnet to 2026-11-04. v1 runs on different contracts with limited features until withdrawals close on 2027-04-30; its cryptography was not inspected (DefiLlama still counts v1 LiquidityManagers, and Klaytn is v1 only). Setup keys are described as from a multi-party ceremony (generated verifier comments). */
  {
    id: 'zerc20',
    name: 'zERC20',
    symbol: null,
    pool: 'v2',
    category: 'defi',
    chains: ['Ethereum', 'Base', 'Arbitrum', 'Polygon', 'BNB Chain', 'Klaytn'],
    tech: ['zk', 'tee'],
    proofSystem: 'Groth16 + Nova',
    curves: ['bn254', 'other'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'Verifier is a UUPS proxy with owner-only upgrades; on mainnet the admin is a Safe needing 3 of 4 signers including one outside the team, upgrades take effect a day after scheduling, and the admin can swap each proof verifier (docs and source).',
    status: 'live',
    why: 'zERC20 v2 verifies Groth16 and Nova/LegoGroth16 proofs over BN254, but every send, withdrawal and merge also needs a signature from an AWS Nitro enclave, so a forged proof alone does not move funds; only the Exit path rests on the proof alone.',
    mitigation: 'partially-mitigated',
    valuation: {
      method: 'defillama',
      slug: 'zerc20'
    },
    site: 'https://zerc20.io',
    x: 'zERC20io',
    sources: [
      {
        label: 'zERC20 docs: security',
        url: 'https://docs.zerc20.io/how-it-works/security'
      },
      {
        label: 'zERC20 docs: circuits',
        url: 'https://docs.zerc20.io/how-it-works/circuits'
      },
      {
        label: 'zERC20 docs: trust',
        url: 'https://docs.zerc20.io/how-it-works/trust'
      },
      {
        label: 'zerc20 repo Verifier.sol',
        url: 'https://github.com/zerc20io/zerc20/blob/HEAD/contracts/src/Verifier.sol'
      },
      {
        label: 'zerc20 repo RootNovaVerifier.sol',
        url: 'https://github.com/zerc20io/zerc20/blob/HEAD/contracts/src/verifiers/generated/RootNovaVerifier.sol'
      },
      {
        label: 'zerc20 repo zkp/Cargo.toml',
        url: 'https://github.com/zerc20io/zerc20/blob/HEAD/zkp/Cargo.toml'
      },
      {
        label: 'zERC20 JoinSplit verifier on Ethereum',
        url: 'https://etherscan.io/address/0x025F5e05355d45f00F42Ed4Cc63e49DD4180498B'
      },
      {
        label: 'zERC20 v2 mainnet launch post (2026-11-04) and v1 migration page',
        url: 'https://zerc20.io/blog/zerc20-v2-launches-on-mainnet'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (Tornado Cash Nova fork; Poseidon UTXO notes). Kept as bn254 because remaining funds (about 1,381 USDC in the USDC pool and 0 ETH by RPC on 2026-12-07) are still withdrawn through BN254 verifiers until the stated 2026-12-21 deadline. SLUG WARNING: the brief lists DefiLlama slug "veil", but that slug is a different Solana project (veilit.xyz, X veilzk); Veil Cash is "veil-cash" (Base, X Veildotcash) and is flagged deprecated with no current TVL. Sherlock audit (2026-03-10) covers the pool contracts and core ZK components. */
  {
    id: 'veil-cash',
    name: 'Veil Cash',
    symbol: 'VEIL',
    pool: 'ETH and USDC pools on Base',
    category: 'defi',
    chains: ['Base'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote:
      'Pools are non-proxy contracts with immutable verifier2/verifier16 and the README says they are not upgradeable; the owner can only update the validator contract (updateValidatorContract).',
    status: 'sunset',
    why: 'DefiLlama lists Veil Cash as zk-SNARK privacy pools on Base, now deprecated; its proof system and verifier are still being checked.',
    mitigation: 'migration-required',
    valuation: {
      method: 'defillama',
      slug: 'veil-cash'
    },
    site: 'https://www.veil.cash/',
    x: 'Veildotcash',
    sources: [
      {
        label: 'Veil docs: intro',
        url: 'https://docs.veil.cash/'
      },
      {
        label: 'Veil docs: deployments (pools, Verifier2, Verifier16) and Sherlock audit note',
        url: 'https://docs.veil.cash/technical/deployments'
      },
      {
        label: 'veil_pool_contracts README',
        url: 'https://github.com/veildotcash/veil_pool_contracts/blob/HEAD/README.md'
      },
      {
        label: 'veil_pool_contracts VeilETHPool.sol',
        url: 'https://github.com/veildotcash/veil_pool_contracts/blob/HEAD/src/VeilPool/VeilETHPool.sol'
      },
      {
        label: 'Veil Verifier2 on Base',
        url: 'https://basescan.org/address/0x69013e62EF76BF1A7B980957607c944C9BD4FDF5'
      },
      {
        label: 'Veil site banner: "Veil is winding down. Deposits are disabled. Withdrawals w…',
        url: 'https://www.veil.cash/'
      },
      {
        label: 'DefiLlama veil-cash',
        url: 'https://api.llama.fi/protocol/veil-cash'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: low. proof system: Groth16 per the 2023 zkSecurity audit of the SMASP contracts; production verifier not located. The Groth16/BN254 statement comes from the zkSecurity 2023 audit of the Silent multi-asset shielded pool (a Groth16 verifier, Baby Jubjub implementation, BN254-based Powers of Tau setup); I downloaded that report from the docs and read its text. The production Ghost Layer (v1.0 with a redacted 0VM) may differ and the Gateway implementation (0x4270...3cb75, 21,946 bytes) is unverified and has no BN254 constants in its bytecode, so classification stays review. DefiLlama TVL is about $5.1K; domains silentprotocol.org and .xyz do not resolve. Later audits (Least Authority 2024, SlowMist 2025) were not read. */
  {
    id: 'silent-protocol',
    name: 'Silent Protocol',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16 (per 2023 audit)',
    curves: ['bn254'],
    risk: 'review',
    curveDependency: null,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote:
      'The DefiLlama-tracked Gateway is an EIP-1967 proxy with an unverified implementation, so who can upgrade it and what it verifies is unknown.',
    status: 'unknown',
    why: 'A 2023 audit describes a Groth16 verifier with a BN254-based setup, but the live gateway contract is unverified and has no BN254 verifier constants; the site is offline.',
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'silent-protocol'
    },
    site: null,
    x: 'silentdao_',
    sources: [
      {
        label: 'Silent Protocol docs: what is Silent Protocol',
        url: 'https://silent-protocol.gitbook.io/silent-protocol-1/introduction-to-silent-protocol/what-is-silent-protocol'
      },
      {
        label: 'Silent Protocol docs: audits',
        url: 'https://silent-protocol.gitbook.io/silent-protocol-1/miscellaneous/audits-and-security'
      },
      {
        label: 'Gateway proxy tracked by DefiLlama',
        url: 'https://etherscan.io/address/0x149c4DD9A1f2A4de605bE2b63d60540A8865a288'
      },
      {
        label: 'DefiLlama silent-protocol',
        url: 'https://api.llama.fi/protocol/silent-protocol'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 (circom/snarkjs). BLS12-381 is established from the public v4 repository (circom keys and FunC verifier). I could not locate the mainnet v4 contract address or code hash: tonnel.network and docs.tonnel.network are up, the API is behind a Cloudflare challenge, and the old front-end bundle lists legacy pools as inactive, so that the deployed code matches the repo is assumed. Not exposed to the BN254 warning per the code. No audit listed by DefiLlama. */
  {
    id: 'tonnel-network',
    name: 'Tonnel Network',
    symbol: 'TONNEL',
    pool: 'v4',
    category: 'defi',
    chains: ['TON'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bls12-381'],
    risk: 'bls12-381',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'In the v4 source a change_code message from the admin (fee recipient) address calls set_code, so contract code and verification keys can be replaced; the deployed contract was not checked.',
    status: 'live',
    why: 'Tonnel v4 checks Groth16 proofs with TON’s BLS12-381 pairing instructions, and its verification keys are on BLS12-381, so funds rely on BLS12-381 rather than BN254.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'tonnel-network'
    },
    site: 'https://tonnel.network',
    x: 'tonnel_network',
    sources: [
      {
        label: 'Tonnel core-v4 proofs.fc',
        url: 'https://github.com/Tonnel-Network/core-v4/blob/HEAD/contracts/imports/proofs.fc'
      },
      {
        label: 'Tonnel core-v4 build/transaction2/verification_key.json',
        url: 'https://github.com/Tonnel-Network/core-v4/blob/HEAD/build/transaction2/verification_key.json'
      },
      {
        label: 'Tonnel core-v4 tonnelv4.fc',
        url: 'https://github.com/Tonnel-Network/core-v4/blob/HEAD/contracts/tonnelv4.fc'
      },
      {
        label: 'Tonnel core (v1) README: needs the BLS12-381 TVM opcodes',
        url: 'https://github.com/Tonnel-Network/core/blob/HEAD/README.md'
      },
      {
        label: 'Tonnel docs: safety and privacy',
        url: 'https://docs.tonnel.network/ton-and-jetton-privacy-pool/safety-and-privacy'
      },
      {
        label: 'DefiLlama tonnel-network',
        url: 'https://api.llama.fi/protocol/tonnel-network'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Bulletproofs (v1, verified off-chain by a relay with an on-chain Ed25519 signature check); Plonkup via zkFold for v2 (testnet only). Review per the brief (plans BLS12-381, no verified production zk deployment). The v1 ledger still holds about $1.9K per DefiLlama; its on-chain script verifies a trusted verifier signature, not a pairing. That v2 uses BLS12-381 is inferred (Plonkup on Plutus V3, whose only pairing builtins are BLS12-381). encoins.io now serves an unrelated site and docs.encoins.io is offline, so site is null. Not exposed to the BN254 warning per repo greps (no BN254 usage). */
  {
    id: 'encoins',
    name: 'Encoins',
    symbol: 'ENCS',
    pool: null,
    category: 'defi',
    chains: ['Cardano'],
    tech: ['zk'],
    proofSystem: 'Bulletproofs (v1)',
    curves: ['bls12-381'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'unknown',
    why: 'ENCOINS v1 range proofs use the BLS12-381 G1 group but the on-chain script only checks a relay Ed25519 signature, and the v2 zk-SNARK design (BLS12-381 on Cardano) has only been run on testnet, so no production BLS12-381 pairing deployment is verified.',
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'encoins'
    },
    site: null,
    x: 'ENCOINS1',
    sources: [
      {
        label: 'encoins-bulletproofs Curve.hs',
        url: 'https://github.com/encryptedcoins/encoins-bulletproofs/blob/HEAD/src/ENCOINS/Crypto/Curve.hs'
      },
      {
        label: 'encoins-core v1 on-chain Plutus.hs',
        url: 'https://github.com/encryptedcoins/encoins-core/blob/HEAD/src/ENCOINS/Core/V1/OnChain/Plutus.hs'
      },
      {
        label: 'ENCOINS v2 Catalyst close-out report',
        url: 'https://github.com/encryptedcoins/encoins-v2/blob/HEAD/1100124%20-%20ENCOINS%20v2%20-%20Close%20out%20report.pdf'
      },
      {
        label: 'zkFold UTxO accumulator script',
        url: 'https://github.com/zkFold/zkfold-cardano/blob/main/zkfold-cardano-scripts/src/ZkFold/Cardano/UPLC/UtxoAccumulator.hs'
      },
      {
        label: 'DefiLlama adapter: tracked ENCOINS ledger and wallet addresses on Cardano',
        url: 'https://raw.githubusercontent.com/DefiLlama/DefiLlama-Adapters/main/projects/encoins/index.js'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Varuna (Marlin-style zkSNARK for R1CS) with SonicKZG10 polynomial commitments over BLS12-377. Built by Provable. Early access opened 2026-08-17 and the launch post expects a public release in Q4 2026, yet DefiLlama already reads about $2.1M of TVL from shield_swap.aleo. The risk page says no independent audit report is published. Not fully private: pairs, amounts, prices and timing are public, and every swap writes a compliance record that an investigator-key holder can decrypt (custodian and policy unpublished). Bridged assets depend on Circle's USDCx bridge and Hyperlane Nexus, which were not assessed. */
  {
    id: 'shield-swap',
    name: 'Shield Swap',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Aleo'],
    tech: ['zk'],
    proofSystem: 'Varuna',
    curves: ['bls12-377'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Deployed shield_swap.aleo has a constructor: edition 0 sets an admin address and later editions need a completed signing operation in shield_swap_multisig_core.aleo; the risk page says administrative and upgrade credentials can pause entry or trading and restrict a position.',
    status: 'live',
    why: "Aleo's Varuna zkSNARK with KZG commitments on BLS12-377 proves Shield Swap's private records and settlements, so BN254 is not used.",
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'shield-swap'
    },
    site: 'https://shield.fi',
    x: 'ShieldFi',
    sources: [
      {
        label: 'Shield Swap site',
        url: 'https://shield.fi/'
      },
      {
        label: 'Shield Swap llms.txt',
        url: 'https://shield.fi/llms.txt'
      },
      {
        label: 'Shield Swap risk disclosures',
        url: 'https://shield.fi/risk'
      },
      {
        label: 'shield_swap.aleo as deployed on Aleo mainnet',
        url: 'https://api.explorer.provable.com/v1/mainnet/program/shield_swap.aleo'
      },
      {
        label: 'snarkVM Environment: PairingCurve = Bls12_377',
        url: 'https://github.com/aleo-labs-protocol/snarkVM/blob/staging/console/network/environment/src/environment.rs'
      },
      {
        label: 'snarkVM Varuna README',
        url: 'https://github.com/aleo-labs-protocol/snarkVM/blob/staging/algorithms/src/snark/varuna/README.md'
      },
      {
        label: 'Provable launch post: early access 2026-08-17, public release expected Q4 2026',
        url: 'https://shield.fi/blog/shield-swap'
      },
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/shield-swap'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. A different project from Umbra Privacy on Solana (umbraprivacy.com). Limited privacy by design: the sender and the receiving address are public, and poor withdrawal hygiene by the receiver removes the benefit. The repository was last pushed on 2026-12-06. */
  {
    id: 'umbra-stealth-ethereum',
    name: 'Umbra (stealth payments)',
    symbol: null,
    pool: 'EVM stealth addresses',
    category: 'defi',
    chains: ['Ethereum', 'Optimism', 'Polygon', 'Base', 'Arbitrum'],
    tech: ['stealth-address'],
    proofSystem: 'Stealth addresses',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'The deployed Umbra contract 0xFb2dc580... (7,110 bytes) has no EIP-1967 proxy slots, no DELEGATECALL and no SELFDESTRUCT; per Umbra.sol the owner (a plain account, 0x5777aa6f...) can only change the ETH toll, toll collector and toll receiver. The bytecode was not compiled and diffed against the repository.',
    status: 'live',
    why: "Payers derive one-time stealth addresses from the receiver's secp256k1 spending and viewing public keys, so neither funds nor privacy rely on a pairing curve or zero-knowledge proofs.",
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'Not listed on DefiLlama (only the unrelated Solana Umbra Privacy V1/V2 and an Eclipse DEX called Umbra appear); stealth payments leave no pooled balance to measure.'
    },
    site: 'https://app.umbra.cash',
    x: 'UmbraCash',
    sources: [
      {
        label: 'Umbra protocol README',
        url: 'https://github.com/ScopeLift/umbra-protocol'
      },
      {
        label: 'umbra-js KeyPair.ts',
        url: 'https://github.com/ScopeLift/umbra-protocol/blob/master/umbra-js/src/classes/KeyPair.ts'
      },
      {
        label: 'Umbra.sol',
        url: 'https://github.com/ScopeLift/umbra-protocol/blob/master/contracts-core/contracts/Umbra.sol'
      },
      {
        label: 'umbra-js chain configs',
        url: 'https://github.com/ScopeLift/umbra-protocol/blob/master/umbra-js/src/classes/Umbra.ts'
      },
      {
        label: 'Umbra contract on Ethereum',
        url: 'https://etherscan.io/address/0xFb2dc580Eed955B528407b4d36FfaFe3da685401'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom/snarkjs) for mixer UTXO create/claim and registration proofs; Arcium MPC for encrypted balances. Same team and token as V2 (DefiLlama parent protocol umbra-privacy); V2 is a separate row. The V1 SDK sends proofs of 64-byte G1 and 128-byte G2 points, the alt_bn128 encoding. I did not assess Arcium's own cryptography or trust model, and found no V1-specific docs or audit (the current docs site documents V2 only). Whether V1 is being wound down after V2 is not stated in what I reached. */
  {
    id: 'umbra-privacy-v1',
    name: 'Umbra Privacy v1',
    symbol: 'UMBRA',
    pool: 'V1',
    category: 'defi',
    chains: ['Solana'],
    tech: ['zk', 'mpc'],
    proofSystem: 'Groth16 + Arcium MPC',
    curves: ['bn254', 'ed25519'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'An upgradeable Solana program; its upgrade authority is one account shared with V2, and who can change the verifying keys is not documented.',
    status: 'live',
    why: 'Mixer UTXO claims are Groth16 proofs checked on Solana with the alt_bn128 syscalls, so pooled funds depend on BN254 proof soundness, while encrypted balances use Arcium MPC over Curve25519.',
    mitigation: 'upgrade-in-progress',
    valuation: {
      method: 'defillama',
      slug: 'umbra-privacy-v1'
    },
    site: 'https://umbraprivacy.com',
    x: 'UmbraPrivacy',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/umbra-privacy-v1'
      },
      {
        label: 'DefiLlama adapter: V1 program UMBRAD2ishebJTcgCLkTkNUx1v3GyoAgpTRPeWoLykh',
        url: 'https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/umbra-privacy/index.js'
      },
      {
        label: 'V1 program on Solana',
        url: 'https://explorer.solana.com/address/UMBRAD2ishebJTcgCLkTkNUx1v3GyoAgpTRPeWoLykh'
      },
      {
        label: '@umbra-privacy/sdk 4.0.0 README',
        url: 'https://unpkg.com/@umbra-privacy/sdk@4.0.0/README.md'
      },
      {
        label: '@umbra-privacy/web-zk-prover',
        url: 'https://www.npmjs.com/package/@umbra-privacy/web-zk-prover'
      }
    ],
    posts: [
      {
        url: 'https://x.com/UmbraPrivacy/status/2129645821046223028',
        stance: 'mitigation-planned'
      }
    ],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 on BN254 (Circom) for every proof; BLS signatures on BN254 for the combined signature of six attesters; Poseidon over the BN254 scalar field. DefiLlama's V2 SOL vault (BxDCkvgZ...) is owned by the nimBUs55... program, which ties V2 to the Nimbus docs. Groth16 soundness rests on a trusted setup (at least one honest participant per phase); if it failed, the escape hatch could drain pool token accounts with no attester. Privacy additionally assumes AWS Nitro hardware and enclave code. Docs say external audits by Accretion and zkSecurity (AI-assisted) were under way in October 2026 and reports were not yet listed; I found no published firm report. A Robinhood Chain deployment is documented with its own governance timelock; the docs say the same circuits are used there, but I did not scan the Robinhood Chain verifier contracts. */
  {
    id: 'umbra-privacy-v2',
    name: 'Umbra Privacy v2',
    symbol: 'UMBRA',
    pool: 'V2 (Nimbus)',
    category: 'defi',
    chains: ['Solana', 'Robinhood Chain'],
    tech: ['zk', 'tee'],
    proofSystem: 'Groth16',
    curves: ['bn254', 'ed25519', 'secp256k1'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'Solana programs are upgradeable by a single upgrade authority (74VMwc2i..., same as V1) with no timelock, and the Groth16 verifying keys are compiled into the program, so only an upgrade changes them; fee and token settings go through a public timelock. The Robinhood Chain pool 0x1224BE8A... is an ERC-1967 proxy.',
    status: 'live',
    why: 'Every deposit, private send and withdrawal carries two Groth16 proofs and one BLS attester signature checked with BN254 pairings (Solana alt_bn128 syscalls), so pooled funds depend on BN254 while privacy rests on AWS Nitro enclaves and ML-KEM.',
    mitigation: 'upgrade-in-progress',
    valuation: {
      method: 'defillama',
      slug: 'umbra-privacy-v2'
    },
    site: 'https://umbraprivacy.com',
    x: 'UmbraPrivacy',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/umbra-privacy-v2'
      },
      {
        label: 'Docs: building blocks',
        url: 'https://docs.nimbusprivacy.xyz/cryptography/overview'
      },
      {
        label: 'Docs: Umbra 101',
        url: 'https://docs.nimbusprivacy.xyz/introduction/umbra-101'
      },
      {
        label: 'Docs: governance and upgrades',
        url: 'https://docs.nimbusprivacy.xyz/security/governance'
      },
      {
        label: 'Docs: trusted setup',
        url: 'https://docs.nimbusprivacy.xyz/security/trusted-setup'
      },
      {
        label: 'Docs: trust assumptions',
        url: 'https://docs.nimbusprivacy.xyz/security/assumptions'
      },
      {
        label: 'Docs: audits and verification',
        url: 'https://docs.nimbusprivacy.xyz/security/audits'
      },
      {
        label: 'Docs: program addresses',
        url: 'https://docs.nimbusprivacy.xyz/resources/addresses'
      },
      {
        label: 'Shielded pool program on Solana',
        url: 'https://explorer.solana.com/address/nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK'
      }
    ],
    posts: [
      {
        url: 'https://x.com/UmbraPrivacy/status/2129645821046223028',
        stance: 'mitigation-planned'
      }
    ],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Shield funds: Aztec rollup validity proofs (UltraHonk/Barretenberg over BN254) checked on Ethereum, plus ECDSA (L1) and Grumpkin Schnorr (L2) attestations; Proof of Clean Hands: V3 Groth16 framework (circom, trusted setup) and a VOLE-in-the-head adapter, verified off-chain; Human Network: Feldman-VSS threshold DKG with DLEQ proofs and ElGamal over BabyJubJub; WaaP: two-party computation custody. human.tech is a company with several products, so this row mainly describes Shield. BN254 exposure comes from Aztec: Shield's own contracts only verify ECDSA and Grumpkin Schnorr signatures, and Shield's docs do not name BN254; the curve is taken from Aztec's Barretenberg sources, and I did not scan Aztec's L1 verifier for v6. Proof of Clean Hands proofs are verified off-chain and attested by a trusted verifier (Hub.sol), so the Groth16 curve there is not on-chain and was not confirmed. Human Network: production decryption runs through a single allowlisted decryptor (the 4-of-6 threshold runs on testnet only), and ElGamal over BabyJubJub is called a harvest-now-decrypt-later target in the docs. Bridge contracts were audited by Nethermind (May 2026); Hexens (2024) covered the Clean Hands circuits and Halborn (2024) the threshold cryptography, per Shield's docs; reports were not read. WaaP (Ika 2PC-MPC) was not examined beyond a press release. */
  {
    id: 'human-tech',
    name: 'human.tech',
    symbol: null,
    pool: 'Shield (Aztec bridge)',
    category: 'network',
    chains: ['Ethereum', 'Aztec'],
    tech: ['zk', 'mpc'],
    proofSystem: 'UltraHonk (Shield)',
    curves: ['bn254', 'other'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote:
      "The Shield L1 portals 0x6c34d666... and 0x477a911f... have no proxy slots, no DELEGATECALL and no SELFDESTRUCT, but share an owner (0x1df665c9...) with pause powers; Shield's docs say L1 has full and deposit-only pauses, L2 has an owner pause, L2 attester and signer keys change after a one-hour delay, and each Aztec upgrade gets new Shield deployments.",
    status: 'live',
    why: "Shield's Ethereum portals release escrowed USDC and WETH against Aztec rollup proofs (UltraHonk over BN254) while its identity proofs are checked off-chain and attested with ECDSA, so BN254 secures the bridged funds and not the privacy.",
    mitigation: 'no-response',
    valuation: {
      method: 'none',
      reason:
        'Not listed on DefiLlama; the Shield USDC portal on Ethereum held about $146 on 2026-12-07 (read on chain) and the WETH portal was not totaled.'
    },
    site: 'https://human.tech',
    x: 'humntech',
    sources: [
      {
        label: 'human.tech llms.txt',
        url: 'https://human.tech/llms.txt'
      },
      {
        label: 'Shield docs: protocol and cryptography',
        url: 'https://support.shield.human.tech/developers/protocol'
      },
      {
        label: 'Shield docs: contracts',
        url: 'https://support.shield.human.tech/contracts'
      },
      {
        label: 'Shield docs home',
        url: 'https://support.shield.human.tech'
      },
      {
        label: 'Clean SDK page',
        url: 'https://human.tech/clean-sdk'
      },
      {
        label: 'Human ID Hub.sol',
        url: 'https://github.com/holonym-foundation/id-hub-contracts/blob/main/contracts/Hub.sol'
      },
      {
        label: 'Shield USDC portal on Ethereum',
        url: 'https://etherscan.io/address/0x6c34d66633ffc36be2dfddc7b0c652fbb305e74c'
      },
      {
        label: 'Barretenberg README',
        url: 'https://github.com/AztecProtocol/aztec-packages/blob/next/barretenberg/README.md'
      },
      {
        label: 'Barretenberg BN254 curve definition',
        url: 'https://github.com/AztecProtocol/aztec-packages/blob/next/barretenberg/cpp/src/barretenberg/ecc/curves/bn254/bn254.hpp'
      },
      {
        label: 'L2BEAT ZK catalog: Barretenberg',
        url: 'https://l2beat.com/zk-catalog/barretenberg'
      },
      {
        label: 'WaaP on Ika, press release',
        url: 'https://cryptoslate.com/press-releases/human-tech-launches-wallet-protocol-on-ika-network-for-decentralized-apps-and-ai-agents/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. Operational incident, not a curve issue: on 2026-11-19 an attacker used a vulnerable self-hosted SigNoz log tool to read session tokens and viewing keys, prepared transfers, and users' apps signed them when opened; about $1.6M left 52 accounts. Private keys were not exposed. Tether froze about 1.55M USDT of the traced funds on 2026-11-23 and return depends on authorities. Fluidkey was back online on 2026-11-20. The audit reports were not fetched. */
  {
    id: 'fluidkey',
    name: 'Fluidkey',
    symbol: null,
    pool: null,
    category: 'defi',
    chains: ['Ethereum', 'Base', 'BNB Chain', 'Polygon', 'Optimism', 'Arbitrum'],
    tech: ['stealth-address'],
    proofSystem: 'Stealth addresses',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'unknown',
    upgradeNote:
      "Accounts are 1/1 Safe smart accounts controlled by a per-address stealth key derived from the user's keys; no Fluidkey-owned protocol contract was reviewed. The app, back end and ENS offchain resolver are run by Fluidkey and can change at any time.",
    status: 'live',
    why: 'Fluidkey derives one-time ERC-5564-style stealth addresses on secp256k1 for 1/1 Safe accounts, so funds and privacy rest on ordinary ECDSA and ECDH, not BN254.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Not listed on DefiLlama; funds stay in each user's own Safe account, so there is no protocol TVL."
    },
    site: 'https://www.fluidkey.com',
    x: 'fluidkey',
    sources: [
      {
        label: 'Technical walkthrough',
        url: 'https://docs.fluidkey.com/technical-documentation/technical-walkthrough'
      },
      {
        label: 'fluidkey-stealth-account-kit generateStealthAddresses.ts',
        url: 'https://github.com/fluidkey/fluidkey-stealth-account-kit/blob/main/src/generateStealthAddresses.ts'
      },
      {
        label: 'Security incident of 19 November 2026',
        url: 'https://docs.fluidkey.com/security/incident-2026-11-19'
      },
      {
        label: 'Incident update of 27 November 2026',
        url: 'https://docs.fluidkey.com/security/incident-2026-11-19-update-2026-11-27'
      },
      {
        label: 'Fluidkey site',
        url: 'https://www.fluidkey.com'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom + snarkjs), Transaction(26,2,2) circuit, Verifier2.sol; Poseidon hashing; the Solana vault program verifies Groth16 through the alt_bn128 syscalls. The pool, circuit and nullifier scheme derive from Privacy Cash's EVM contracts (four audits); the Sherwood layer has only an AI-supervised review (Fable 5) and a firm audit is on its roadmap. Deposits and withdrawals show amounts and assets publicly. Auto Mode addresses are custodial (held by Turnkey) and wZEC is backed by a Sherwood-run keeper, so neither is trustless. The Solana sister vault program (derived from the zkcash/Privacy Cash program) also imports sol_alt_bn128_group_op and sol_poseidon and contains groth16.rs, so it relies on BN254 as well; DefiLlama counts only the Robinhood Chain vault. */
  {
    id: 'sherwood',
    name: 'Sherwood',
    symbol: 'SHERWOOD',
    pool: 'Vault',
    category: 'defi',
    chains: ['Robinhood Chain', 'Solana'],
    tech: ['zk', 'stealth-address'],
    proofSystem: 'Groth16',
    curves: ['bn254', 'secp256k1'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote:
      'SherwoodVault is described as immutable (no EIP-1967 slots on chain). SwapLogic (view-only router builder) is a UUPS proxy and wZEC is upgradeable. The Admin 0x93080bdF... (no contract code, so a plain account) registers assets, manages the router allowlist, sets the fee (capped at 10%) and authorizes SwapLogic upgrades; the docs say it cannot touch user funds or forge proofs. The Solana vault program GiZYK8Hp... is upgradeable (authority HFcYknznKEVfRYdQZrfF2seSNAz8zWVkKrVyRBduiCLW, a system-owned account).',
    status: 'live',
    why: 'Each withdrawal or private swap is a Groth16 proof over BN254 checked by the snarkjs-generated Verifier2 contract, so vault funds depend on BN254 proof soundness while note privacy comes from Poseidon commitments and the anonymity set.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'sherwood'
    },
    site: 'https://sherwood.cash',
    x: 'sherw00d_cash',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/sherwood'
      },
      {
        label: 'Docs: zero-knowledge proofs',
        url: 'https://sherwood.cash/docs/technical/zero-knowledge'
      },
      {
        label: 'Docs: contract addresses',
        url: 'https://sherwood.cash/docs/contracts'
      },
      {
        label: 'Docs: audit',
        url: 'https://sherwood.cash/docs/audit'
      },
      {
        label: 'llms.txt',
        url: 'https://sherwood.cash/llms.txt'
      },
      {
        label: 'Privacy Cash EVM core with four published audits (HashCloak, Nethermind, Zigt…',
        url: 'https://github.com/Privacy-Cash/privacy-cash-core-evm'
      },
      {
        label: 'Verifier2 on Robinhood Chain',
        url: 'https://robinhoodchain.blockscout.com/address/0x3d7bEA6294BC033fAA7e0e06F2D94088106CDb79'
      },
      {
        label: 'Solana vault program',
        url: 'https://explorer.solana.com/address/GiZYK8HpC75FGAAamAiJryMrykGQAJ91gEGGtxzgtCmJ'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 with Poseidon commitments in a 26-level Merkle tree (Tornado Nova-style, 1-in-1-out notes). HashCloak reviewed only the Nova module (single auditor, 2026-07-15 to 17): 0 critical, high or medium findings, 1 low and 2 informational, all resolved. The audit text names Groth16 but not the curve; BN254 comes from the deployed program's alt_bn128 syscall import. The GitHub account also hosts ceremony repositories (voidify-ceremony-record and others), which I did not review. DefiLlama counts SOL and USDC as TVL and VOID as staking. */
  {
    id: 'voidify',
    name: 'Voidify',
    symbol: 'VOID',
    pool: 'Classic and Nova pools',
    category: 'defi',
    chains: ['Solana'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'An upgradeable Solana program with a single upgrade authority; no timelock or multisig is documented.',
    status: 'live',
    why: "The Anchor program verifies Groth16 proofs with Solana's alt_bn128 syscalls before releasing pool funds, so funds depend on BN254 proof soundness.",
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'voidify'
    },
    site: 'https://voidifycto.com/',
    x: 'VoidifyPrivacy',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/voidify'
      },
      {
        label: 'HashCloak code review and security assessment, 2026-07-17',
        url: 'https://github.com/VoidifyCommunity/voidify-smart-contract-audit/blob/main/audit/Voidify%20Review%20and%20Security%20Assessment.pdf'
      },
      {
        label: 'Voidify smart contract and audit repository',
        url: 'https://github.com/VoidifyCommunity/voidify-smart-contract-audit'
      },
      {
        label: 'DefiLlama adapter',
        url: 'https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/voidify/index.js'
      },
      {
        label: 'Core program on Solana',
        url: 'https://explorer.solana.com/address/4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Halo2 (PSE fork) with KZG commitments checked by generated on-chain verifier contracts; Poseidon2 hashing; ElGamal over Grumpkin for the viewing key held by an anonymity revoker. The audit covers circuits, core contracts and client code (2025-03-25, one medium and three informational findings, all fixed) but excludes the on-chain Halo2 verifier and the Poseidon2 circuit component. The older zkOS-monorepo is deprecated in favour of BlankSquare's repository. The audit report does not name the commitment scheme; KZG and BN254 come from the verifier template and the deployed verifiers. An anonymity-revoker key exists by design. DefiLlama TVL is about $1.2K. */
  {
    id: 'common',
    name: 'Common',
    symbol: null,
    pool: 'Shielder',
    category: 'defi',
    chains: ['Arbitrum', 'Aleph Zero EVM'],
    tech: ['zk'],
    proofSystem: 'Halo2 (KZG)',
    curves: ['bn254', 'other'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'The Shielder at 0x5A0dea46... on Arbitrum is an ERC-1967 proxy (implementation 0xb5832ef5...); owner() is a contract account (171 bytes of code) that was not identified. The three verifier contracts are referenced as immutables by the implementation.',
    status: 'live',
    why: 'The Shielder proxy delegates proof checks to three generated Halo2/KZG verifier contracts that call the BN254 ecPairing precompile, so shielded funds depend on BN254 soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'common'
    },
    site: 'https://common.fi',
    x: 'Common__App',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/common'
      },
      {
        label: 'Common site',
        url: 'https://common.fi'
      },
      {
        label: 'zkSecurity audit of Shielder',
        url: 'https://reports.zksecurity.xyz/reports/aleph-zero-shielder/'
      },
      {
        label: 'BlankSquare monorepo',
        url: 'https://github.com/Cardinal-Cryptography/blanksquare-monorepo'
      },
      {
        label: 'Halo2Verifier.sol template',
        url: 'https://github.com/Cardinal-Cryptography/blanksquare-monorepo/blob/main/crates/halo2-verifier/templates/Halo2Verifier.sol'
      },
      {
        label: 'Shielder proxy on Arbitrum',
        url: 'https://arbiscan.io/address/0x5A0dea46A96a5b578c9cf1730f461eD0bC9C32c6'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16-style verifier contract (BN254 ecAdd, ecMul, ecPairing calls) plus a Poseidon hasher, inferred from bytecode; no documentation found. No working site (www.stelx.app returns a Vercel DEPLOYMENT_NOT_FOUND page), docs, GitHub, audit or X handle was found, so the classification rests on deployed bytecode read over public RPC and not on any project statement. DefiLlama TVL is about $76, so status is unknown rather than clearly live. How privacy is achieved is not documented, hence the null privacy exposure. */
  {
    id: 'stelx',
    name: 'STELX',
    symbol: 'STELX',
    pool: 'Shielded pool',
    category: 'defi',
    chains: ['Robinhood Chain'],
    tech: ['zk'],
    proofSystem: 'Groth16 (from bytecode)',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'no',
    upgradeNote:
      "Bytecode only: the pool 0x7005aA5d... has no EIP-1967 slots, no DELEGATECALL and no SELFDESTRUCT, and its verifier and hasher are embedded as immutable addresses; DefiLlama's adapter says the token set is fixed at deployment.",
    status: 'unknown',
    why: 'The pool contract points to a standalone Groth16 verifier (BN254 ecAdd, ecMul and ecPairing calls) and a Poseidon hasher, so deposits most likely depend on BN254 proof soundness; no documentation was found to confirm it.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'stelx'
    },
    site: null,
    x: null,
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/stelx'
      },
      {
        label: 'DefiLlama adapter',
        url: 'https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/stelx/index.js'
      },
      {
        label: 'Pool on Robinhood Chain',
        url: 'https://robinhoodchain.blockscout.com/address/0x7005aA5deaF8433d72fdc6B56a7ccC225F51FB5C'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Not documented; bytecode shows a Groth16-style BN254 pairing check (precompiles 0x06, 0x07, 0x08), Poseidon, a Merkle root and a nullifier set. No site, docs, source repository or audit was found; DefiLlama flags the URL as dead and TVL fell from about $14K to about $47. The classification rests on deployed bytecode read over the public Monad RPC (implementation 0x6a97ab7f..., 23,330 bytes, with BN254 constants and the three precompile calls; selectors include nullifiers, merkleRoot, rootHistory, poseidon, pendingDeposit, complianceManager). A complianceManager hook exists. Treat as review-worthy until the project publishes its circuits. */
  {
    id: 'murk-finance',
    name: 'Murk Finance',
    symbol: null,
    pool: 'MurkPool',
    category: 'defi',
    chains: ['Monad'],
    tech: ['zk'],
    proofSystem: 'Groth16 (from bytecode)',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: null,
    upgradeable: 'yes',
    upgradeNote:
      'MurkPool proxy 0x851DA49C... is a UUPS proxy (EIP-1967 implementation 0x6a97ab7f...; upgradeToAndCall present); owner() is a contract account of 171 bytes that was not identified; paused() reads false.',
    status: 'unknown',
    why: 'The UUPS pool implementation contains an inline BN254 pairing check next to Poseidon, Merkle-root and nullifier state, so shielded balances most likely depend on BN254 proof soundness; no documentation was found to confirm the circuit.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'murk-finance'
    },
    site: null,
    x: 'murkfinance',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/murk-finance'
      },
      {
        label: 'DefiLlama adapter',
        url: 'https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/murk/index.js'
      },
      {
        label: 'Murk GitHub organization',
        url: 'https://github.com/murkfinance'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (browser-proved; separate deposit and withdrawal verifier contracts); Poseidon2 and Poseidon6 hasher contracts. The docs name Groth16 but not the curve; BN254 comes from the deployed verifiers' bytecode. The trusted setup records one operator trust domain and no independent contributors, so soundness rests on that operator. The docs themselves mark mainnet readiness, outside review and production privacy as unapproved, and the audit page does not name the reviewer. The app bundle also references MegaETH mainnet but the docs describe Robinhood Chain only. TVL is about $15 (0.01 ETH). */
  {
    id: 'nullark',
    name: 'Nullark',
    symbol: 'NARK',
    pool: 'ETH pool',
    category: 'defi',
    chains: ['Robinhood Chain'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'The pool 0xf2F67b5C... has no DELEGATECALL and no EIP-1967 slots, and its verifier addresses are embedded. An owner timelock (0x9BB991eF..., 6,550 bytes) exists and the docs say the pool fee is mutable (33 bps at deployment); the other owner powers are not described.',
    status: 'live',
    why: 'Deposits and withdrawals are checked by two snarkjs-style Groth16 verifier contracts that use the BN254 precompiles, so pool ETH depends on BN254 proof soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'nullark'
    },
    site: 'https://nullark.com',
    x: 'nullarkcom',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/nullark'
      },
      {
        label: 'Docs: security',
        url: 'https://docs.nullark.com/security'
      },
      {
        label: 'Docs: proof system',
        url: 'https://docs.nullark.com/security/proof-system'
      },
      {
        label: 'Docs: current runtime',
        url: 'https://docs.nullark.com/reference/current-runtime'
      },
      {
        label: 'Docs: audit report',
        url: 'https://docs.nullark.com/security/audit-report'
      },
      {
        label: 'Withdrawal verifier on Robinhood Chain',
        url: 'https://robinhoodchain.blockscout.com/address/0x5F781102186728447Ab94a4F2d3F0616eaA707ED'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: low. proof system: PLONK as in Aztec Connect (barretenberg); not confirmed for Nata's own deployment. Half-checked. DefiLlama's first TVL point was about $182K on 2023-10-22 and the current value is about $0.01; the eNATA token (10 billion supply, name and symbol read on chain) exists on Polygon at 0x736295c8.... I found no working site or Nata rollup contract addresses. Upstream Aztec Connect stopped rollup operations on 2024-03-31, and its RollupProcessorV3 on Ethereum was drained of about $2.2M on 2026-06-14 through a settlement-boundary mismatch in processRollup (a logic flaw, not a curve break); whether Nata's fork has the same code path is unknown. Treat as abandoned unless the team shows otherwise. */
  {
    id: 'nata-network',
    name: 'Nata Network',
    symbol: 'eNATA',
    pool: null,
    category: 'network',
    chains: ['Polygon'],
    tech: ['zk'],
    proofSystem: 'PLONK',
    curves: ['bn254'],
    risk: 'review',
    curveDependency: true,
    fundExposure: null,
    privacyExposure: null,
    upgradeable: 'unknown',
    upgradeNote: null,
    status: 'unknown',
    why: "Nata's GitHub account forks Aztec Connect and barretenberg (PLONK on the bn128 curve), so a Nata rollup would verify BN254 proofs, but no live deployment, docs or contract addresses were found.",
    mitigation: null,
    valuation: {
      method: 'defillama',
      slug: 'nata-network'
    },
    site: null,
    x: 'nata_network_io',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/nata-network'
      },
      {
        label: 'Nata Network GitHub account',
        url: 'https://github.com/shichiro-nakahara?tab=repositories'
      },
      {
        label: 'aztec-connect fork',
        url: 'https://github.com/shichiro-nakahara/aztec-connect'
      },
      {
        label: 'Barretenberg README',
        url: 'https://github.com/AztecProtocol/aztec-packages/blob/next/barretenberg/README.md'
      },
      {
        label: 'Aztec Connect on L2BEAT mirror',
        url: 'https://ethbeat.org/scaling/projects/aztecconnect'
      },
      {
        label: 'Aztec Connect Verifier28x32 on Ethereum',
        url: 'https://etherscan.io/address/0xb7baA1420f88b7758E341c93463426A2b7651CFB'
      },
      {
        label: 'Report on the June 2026 Aztec Connect exploit',
        url: 'https://dev.to/mrtd/deprecated-aztec-connect-contract-drained-of-219m-three-years-after-shutdown-1mc1'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: Groth16 (circom + snarkjs) with Poseidon incremental Merkle trees; four fixed denominations. The docs state Groth16 but not the curve; BN254 comes from the deployed verifiers on all four chains (pool code is 22,208 bytes on each). No audit was found. TVL is $0, so there is no measurable balance at risk today. Docs mention a 2% deposit fee, relayers and fixed denominations. */
  {
    id: 'vortexo',
    name: 'Vortexo',
    symbol: null,
    pool: 'Fixed pools',
    category: 'defi',
    chains: ['Ethereum', 'BNB Chain', 'Arbitrum', 'Base'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'The Ethereum pool 0xcf75982d... has no EIP-1967 slots and no DELEGATECALL, and its verifier and hasher are embedded as addresses. It does have an owner() that is a plain account (0xd034f427...), and what that owner may do was not documented; the docs claim no admin function can freeze a pool or block a valid withdrawal.',
    status: 'live',
    why: 'Withdrawals are Groth16 proofs checked on-chain by snarkjs-style verifiers that call the BN254 ecPairing precompile, so pool funds depend on BN254 proof soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'vortexo'
    },
    site: 'https://vortexo.fun/',
    x: 'thevortexo',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/vortexo'
      },
      {
        label: 'Docs: overview',
        url: 'https://vortexo.mintlify.site/'
      },
      {
        label: 'App bundle',
        url: 'https://vortexo.fun/assets/index-Ch8zcdYZ.js'
      },
      {
        label: 'Ethereum pool',
        url: 'https://etherscan.io/address/0xcf75982da77A13d85919A00aEf290343cada5111'
      },
      {
        label: 'Vortexo GitHub organization',
        url: 'https://github.com/VortexoOfficial'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: Groth16 verifiers (withdrawal and ragequit) in the Privacy Pools architecture; BN254 constants and pairing calls in both on-chain verifiers. The zipcoin.cash site returns 404 and the zipcoincash GitHub repository and organization are gone, so there is no project documentation; the classification rests on deployed contracts read over public RPC (Entrypoint ABI matches the Privacy Pools design with withdraw, relay and ragequit). Three pools were registered at launch (one holds ZC). DefiLlama's audit links point to payy.network reports (noir-proofs, halo2-zk), which I did not read and which are not shown to cover Zipcoin's contracts. TVL is $0 apart from about $42 of ZC counted as staking. */
  {
    id: 'zipcoin',
    name: 'Zipcoin',
    symbol: 'ZC',
    pool: 'Privacy pool',
    category: 'defi',
    chains: ['Ethereum'],
    tech: ['zk'],
    proofSystem: 'Groth16',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'The Entrypoint 0x7a8DA01D... is a UUPS proxy (implementation 0x15e35502...) with role-based admin, registerPool, removePool, updatePoolConfiguration and windDownPool functions; the pools reference their verifiers as embedded addresses.',
    status: 'unknown',
    why: 'Withdrawals and ragequits are Groth16 proofs checked by two on-chain BN254 verifier contracts behind an upgradeable Privacy Pools Entrypoint, so pool funds depend on BN254 proof soundness.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'zipcoin'
    },
    site: null,
    x: 'zipcoincash',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/zipcoin'
      },
      {
        label: 'DefiLlama adapter',
        url: 'https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/zipcoin/index.js'
      },
      {
        label: 'Entrypoint on Ethereum',
        url: 'https://etherscan.io/address/0x7a8DA01D241C3cFcF7803cdB007EcE5663749193'
      },
      {
        label: 'ZC pool',
        url: 'https://etherscan.io/address/0x6d0eba4d1e2665bf2256507e8b0124c647ada422'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: SP1 zkVM proofs verified on Ethereum by an immutable Groth16 leaf verifier; the EVM pool uses one fixed Groth16 circuit; Bitcoin side uses Pedersen commitments and Bulletproofs+. SP1 proves in a STARK system internally but the on-chain check is Groth16 over BN254, which is what matters here. The EVM pool's ceremony had 176 contributions sealed with Bitcoin block 968840, and the swap-batch Groth16 key has published ceremony artifacts. The README points to audit/AUDITS.md for the review history, which I did not read. The Bitcoin-side asset layer (secp256k1) is not exposed to BN254 but the bridge back to Ethereum is. */
  {
    id: 'tacit',
    name: 'Tacit',
    symbol: 'TAC',
    pool: 'ConfidentialPool',
    category: 'defi',
    chains: ['Ethereum', 'Base', 'Robinhood Chain'],
    tech: ['zk', 'stealth-address'],
    proofSystem: 'SP1 → Groth16',
    curves: ['bn254', 'secp256k1'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'partial',
    upgradeNote:
      "The ConfidentialPool, router and SP1 guests are immutable (no proxy, upgrade path or pause switch). The CollateralEngine (cUSD and cBTC escrow) is governed by an ops multisig (0x006CD14F...), which is also the pool's lineage steward able to deploy one successor generation that users opt into.",
    status: 'live',
    why: "On Ethereum, SP1 state proofs and the EVM pool's own circuit are verified by immutable Groth16 contracts over BN254, so funds depend on BN254 soundness, while the Bitcoin side hides amounts with secp256k1 Pedersen commitments and Bulletproofs+.",
    mitigation: 'investigating',
    valuation: {
      method: 'defillama',
      slug: 'tacit'
    },
    site: 'https://tacit.finance',
    x: 'tacitfi',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/tacit'
      },
      {
        label: 'Tacit README',
        url: 'https://github.com/src-company/tacit'
      },
      {
        label: 'Deployments',
        url: 'https://github.com/src-company/tacit/blob/main/docs/DEPLOYMENTS.md'
      },
      {
        label: 'Security policy and production contract list',
        url: 'https://github.com/src-company/tacit/blob/main/SECURITY.md'
      },
      {
        label: 'SP1 Groth16 verifier on Ethereum',
        url: 'https://etherscan.io/address/0xb69f2584CBcFf99a58C4e7002E8b89Af54a6f4e2'
      },
      {
        label: 'EVM pool TransactVerifier',
        url: 'https://etherscan.io/address/0x000000b1c0e84CEc8AdF8278B90c4d6400DfB153'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: medium. proof system: BFV FHE with threshold decryption (TrBFV, Shamir DKG); Noir circuits proved with Barretenberg UltraHonk for DKG and decryption; OpenVM zkVM compute proofs verified through a Halo2 verifier, plus RISC Zero receipts. BN254 is used by every on-chain proof route I found (UltraHonk, OpenVM Halo2, RISC Zero), but I only confirmed the OpenVM verifier on chain, not the Honk verifier contracts, and I did not trace exactly how much fee escrow, bonds or slashing depend on each proof. Privacy needs fewer than T+1 colluding ciphernodes (10 of 19 in the Small setting at launch). The 2026-08-17 Zenith audit of six files found 62 issues (1 critical, 6 high) and excludes Rust, circuits and the RISC Zero verifier; Zenith warned more bugs are likely. DefiLlama marks the sUSDS TVL as double counted. */
  {
    id: 'the-interfold',
    name: 'The Interfold',
    symbol: 'FOLD',
    pool: null,
    category: 'network',
    chains: ['Ethereum'],
    tech: ['fhe', 'zk', 'mpc'],
    proofSystem: 'BFV FHE + UltraHonk',
    curves: ['bn254'],
    risk: 'bn254',
    curveDependency: true,
    fundExposure: true,
    privacyExposure: false,
    upgradeable: 'yes',
    upgradeNote:
      'The Interfold core contract 0x28cF63B4... is an EIP-1967 proxy (implementation 0x197e31ea..., admin 0xb3985d7f...); registries are owner-controlled and slashing and bonding sit in separate contracts.',
    status: 'live',
    why: 'Committee key-generation and decryption proofs (Noir/UltraHonk) and OpenVM compute proofs (Halo2) are verified on Ethereum over BN254, while input privacy rests on BFV FHE with threshold decryption by ciphernodes.',
    mitigation: 'no-response',
    valuation: {
      method: 'defillama',
      slug: 'the-interfold'
    },
    site: 'https://www.theinterfold.com/',
    x: 'theinterfold',
    sources: [
      {
        label: 'DefiLlama listing',
        url: 'https://defillama.com/protocol/the-interfold'
      },
      {
        label: 'Interfold README',
        url: 'https://github.com/theinterfold/interfold'
      },
      {
        label: 'Docs: cryptography',
        url: 'https://docs.theinterfold.com/learn/cryptography'
      },
      {
        label: 'OpenVmReceiptVerifier.sol',
        url: 'https://github.com/theinterfold/interfold/blob/main/packages/interfold-contracts/contracts/verifiers/OpenVmReceiptVerifier.sol'
      },
      {
        label: 'Contract audits index',
        url: 'https://github.com/theinterfold/interfold/blob/main/packages/interfold-contracts/audits/README.md'
      },
      {
        label: 'Mainnet deployed contracts',
        url: 'https://github.com/theinterfold/interfold/blob/main/packages/interfold-contracts/deployed_contracts.json'
      },
      {
        label: 'OpenVM receipt verifier on Ethereum',
        url: 'https://etherscan.io/address/0xaf286eD5248009B8291C6b4cDB5EfB663687A330'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. The classification as 'other' is firm because Whirlpool is a Bitcoin coinjoin with no pairing curve. The offline status is inferred from the 2024-04-24 arrests and domain seizure plus Ashigaru's wording; I did not find a Samourai statement or a live probe. Some outlets reverse the two sentence lengths; the IRS-CI release says Rodriguez 5 years and Hill 4 years. Coins mixed earlier are ordinary Bitcoin outputs in users' own wallets, so nothing is frozen, but remixing through Samourai is not possible. Its protocol lives on as Ashigaru Whirlpool (separate row). */
  {
    id: 'samourai-whirlpool',
    name: 'Whirlpool (Samourai)',
    symbol: null,
    pool: 'Coinjoin rounds (coordinator stopped)',
    category: 'defi',
    chains: ['Bitcoin'],
    tech: ['coinjoin'],
    proofSystem: 'CoinJoin (RSA blind signatures)',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'No on-chain contract: mixes are ordinary Bitcoin transactions arranged by a coordinator server that Samourai operated and that is no longer running.',
    status: 'sunset',
    why: 'Whirlpool arranged fixed-size Bitcoin coinjoins using Chaumian RSA blind signatures and ordinary secp256k1 transactions, so no pairing curve or zero-knowledge proof secured funds or privacy, and the Samourai coordinator stopped after the April 2024 takedown.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "No verifiable current unspent amount: the Samourai coordinator has been offline since the April 2024 takedown, no public source tracking unspent Whirlpool outputs was found, and Ashigaru says it cannot identify valid Samourai pool outputs without Samourai's Tx0 database."
    },
    site: null,
    x: null,
    sources: [
      {
        label: 'CoinDesk, 2024-04-24: founders arrested, servers and domain taken',
        url: 'https://www.coindesk.com/policy/2024/04/24/samourai-wallet-founders-arrested-and-charged-with-money-laundering'
      },
      {
        label: 'IRS Criminal Investigation: sentences of 5 and 4 years (2025-11-06 and 2025-1…',
        url: 'https://www.irs.gov/compliance/criminal-investigation/founders-of-samourai-wallet-cryptocurrency-mixing-service-sentenced-to-five-and-four-years-in-prison'
      },
      {
        label: 'Ashigaru announcement: describes the original Whirlpool design (RSA keys in t…',
        url: 'https://ashigaru.rs/news/announcement-whirlpool/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. Announced 2025-06-23 as an implementation of Samourai's Whirlpool: Tx0 pays a fixed 5% anti-Sybil fee of the pool size, up to 20 premix outputs per Tx0, first-mix forward anonymity set of 5 to 10, native SegWit only, multisig mix-to outputs refused. Security notice 2026-11-12: on 2026-11-05 an intruder with command execution on the project's Git server altered the unsigned part of the PGP-signed manifest that Ashigaru mobile uses for updates and PayNym and Soroban URLs; no signing key was obtained, no Bitcoin at risk was identified, and a parser fix was still in development. The project says it has no social media presence, so the X handle is null. The coordinator is reachable only over Tor, so current liveness rests on the project's own news and release notes, not on a probe. */
  {
    id: 'ashigaru-whirlpool',
    name: 'Ashigaru Whirlpool',
    symbol: null,
    pool: 'Coinjoin rounds',
    category: 'defi',
    chains: ['Bitcoin'],
    tech: ['coinjoin'],
    proofSystem: 'CoinJoin (RSA blind signatures)',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'No on-chain contract; behaviour is set by the Tor-only coordinator and the wallet software, both controlled by the Ashigaru project.',
    status: 'live',
    why: 'Ashigaru Whirlpool is a Tor-only Chaumian coinjoin coordinator (RSA blind signatures) over ordinary secp256k1 Bitcoin transactions, so no pairing curve or zero-knowledge proof secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        "Pools are fixed at 0.25 and 0.025 BTC, but the coordinator is Tor-only and publishes no verifiable current unspent total that I could reach; Ashigaru also does not reuse Samourai's pool liquidity."
    },
    site: 'https://ashigaru.rs',
    x: null,
    sources: [
      {
        label: 'Announcement: new Zerolink coinjoin coordinator, 2025-06-23',
        url: 'https://ashigaru.rs/news/announcement-whirlpool/'
      },
      {
        label: 'Ashigaru news index',
        url: 'https://ashigaru.rs/news/'
      },
      {
        label: 'Mobile wallet v1.2.0, 2026-11-04',
        url: 'https://ashigaru.rs/news/mobile-wallet-v1-2-0/'
      },
      {
        label: 'Security notice, 2026-11-12: unauthorized access to the Git server',
        url: 'https://ashigaru.rs/news/security-notice-2026-11-12/'
      },
      {
        label: 'Ashigaru home page',
        url: 'https://ashigaru.rs/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: PoDLE (proof of discrete-log equivalence over secp256k1) commitments for takers; NaCl-encrypted maker/taker messages; fidelity bonds. Not a curve issue, but the main client is retired: the reference repository shows 'archived by the owner on Nov 4, 2026' and its README says not to use the code because major and minor vulnerabilities will not be patched, singling out a send-side PayJoin (BIP78) flaw in v0.7.0 to v0.9.12 that lets a malicious receiver redirect the full value of the spent coins. Secondary sources date the first archiving and the final v0.9.12 release to April 2026, so the dates differ between sources. JoinMarket NG says makers and takers of both implementations share one market; I did not audit it or observe live order-book data. The joinmarket.me domain now redirects to a third-party page, so it is not used as a source. */
  {
    id: 'joinmarket',
    name: 'JoinMarket',
    symbol: null,
    pool: 'Maker–taker coinjoin',
    category: 'defi',
    chains: ['Bitcoin'],
    tech: ['coinjoin'],
    proofSystem: 'CoinJoin (PoDLE)',
    curves: ['secp256k1', 'ed25519'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'No on-chain contract; behaviour is set by the maker and taker client software. The reference client is archived and the market continues through a wire-compatible rewrite.',
    status: 'live',
    why: 'JoinMarket coinjoins are peer-to-peer Bitcoin transactions on secp256k1 with PoDLE commitments and NaCl-encrypted coordination, so no pairing curve or zero-knowledge SNARK secures funds or privacy.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'JoinMarket has no pooled balance and no public source of current unspent mixed amounts; its order-book watchers list maker offers (available liquidity), which are not unspent mixed amounts.'
    },
    site: 'https://github.com/JoinMarket-Org',
    x: null,
    sources: [
      {
        label: 'joinmarket-clientserver',
        url: 'https://github.com/JoinMarket-Org/joinmarket-clientserver'
      },
      {
        label: 'jmbitcoin secp256k1_main.py',
        url: 'https://github.com/JoinMarket-Org/joinmarket-clientserver/blob/master/src/jmbitcoin/secp256k1_main.py'
      },
      {
        label: 'podle.py',
        url: 'https://github.com/JoinMarket-Org/joinmarket-clientserver/blob/master/src/jmclient/podle.py'
      },
      {
        label: 'enc_wrapper.py',
        url: 'https://github.com/JoinMarket-Org/joinmarket-clientserver/blob/master/src/jmdaemon/enc_wrapper.py'
      },
      {
        label: 'Sourcing commitments',
        url: 'https://github.com/JoinMarket-Org/joinmarket-clientserver/blob/master/docs/SOURCING-COMMITMENTS.md'
      },
      {
        label: 'JoinMarket NG README',
        url: 'https://github.com/joinmarket-ng/joinmarket-ng'
      },
      {
        label: 'Release tracker: v0.9.12 as the final reference release',
        url: 'https://newreleases.io/project/github/JoinMarket-Org/joinmarket-clientserver/release/v0.9.12'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  },
  /* confidence: high. proof system: WabiSabi keyed-verification anonymous credentials (KVAC over secp256k1) with zero-knowledge range and balance proofs. The curve comes from the package description of the WabiSabi library that Wasabi depends on; I did not read its source. zkSNACKs stopped its own coordinator on 2024-06-01, so rounds depend on independently run coordinators; the Kruw page, Wabisator and LiquiSabi load their data with JavaScript and showed no live figures in this pass, so current round activity is unverified beyond Wasabi's active release cadence. Coordinator-run coinjoins add a trust assumption for privacy (the coordinator sees network metadata); a Wasabi security incident disclosure for 2024-07-09/10 exists on GitHub (discussion 13249) and was not read. */
  {
    id: 'wasabi-wallet-coinjoin',
    name: 'Wasabi Wallet',
    symbol: null,
    pool: 'Coinjoin rounds',
    category: 'defi',
    chains: ['Bitcoin'],
    tech: ['coinjoin'],
    proofSystem: 'WabiSabi coinjoin',
    curves: ['secp256k1'],
    risk: 'other',
    curveDependency: false,
    fundExposure: false,
    privacyExposure: false,
    upgradeable: 'no',
    upgradeNote:
      'No on-chain contract; behaviour is set by the wallet client and whichever coordinator a user connects to.',
    status: 'live',
    why: 'WabiSabi credentials are keyed-verification anonymous credentials over secp256k1 with no pairings, so neither funds nor privacy depend on BN254 or BLS12-381.',
    mitigation: null,
    valuation: {
      method: 'none',
      reason:
        'Wabisator and LiquiSabi report coinjoin volume and round data for WabiSabi coordinators, not a verifiable current unspent mixed amount.'
    },
    site: 'https://wasabiwallet.io',
    x: 'wasabiwallet',
    sources: [
      {
        label: 'WabiSabi 1.3.1 NuGet package metadata',
        url: 'https://api.nuget.org/v3-flatcontainer/wabisabi/1.3.1/wabisabi.nuspec'
      },
      {
        label: 'Wasabi package versions',
        url: 'https://github.com/WalletWasabi/WalletWasabi/blob/master/Directory.Packages.props'
      },
      {
        label: 'NWabiSabi repository named in the package metadata',
        url: 'https://github.com/zkSNACKs/NWabiSabi'
      },
      {
        label: 'Wasabi Wallet repository',
        url: 'https://github.com/WalletWasabi/WalletWasabi'
      },
      {
        label: 'Wasabi releases',
        url: 'https://github.com/WalletWasabi/WalletWasabi/releases'
      },
      {
        label: 'zkSNACKs stops its coinjoin coordinator on 1 June 2024',
        url: 'https://blog.wasabiwallet.io/zksnacks-is-discontinuing-its-coinjoin-coordination-service-1st-of-june/'
      },
      {
        label: 'Kruw coordinator page',
        url: 'https://kruw.io/'
      },
      {
        label: 'Wabisator coordinator monitor',
        url: 'https://wabisator.com/'
      },
      {
        label: 'LiquiSabi round tracker',
        url: 'https://liquisabi.com/'
      }
    ],
    posts: [],
    lastVerified: '2026-12-07'
  }
]
