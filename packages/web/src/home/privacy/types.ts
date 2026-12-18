/**
 * The Privacy Dashboard's data model (/privacy). The registry (registry.ts) holds what the team has
 * classified, the market document (market.ts) holds the figures read from public data sources, and
 * the dataset (dataset.ts) joins the two. These modules stay free of browser, React and Vite
 * globals: the Vite config, the scripts, the tests and the privacy-data Worker import them too.
 */

/**
 * The classes of the exposure chart. Every entry sits in exactly one; an entry that depends on both
 * BN254 and BLS12-381 is filed under BN254, and its row still lists every curve.
 */
export type RiskClass = 'bn254' | 'bls12-381' | 'review' | 'frozen' | 'other'

/** The chart's order: the risk classes first, clockwise from the top */
export const RISK_CLASSES: readonly RiskClass[] = [
  'bn254',
  'bls12-381',
  'review',
  'frozen',
  'other'
]

export type Category = 'token' | 'pool' | 'defi' | 'network'
export const CATEGORIES: readonly Category[] = ['token', 'pool', 'defi', 'network']

export type Curve =
  | 'bn254'
  | 'bls12-381'
  | 'bls12-377'
  | 'pallas-vesta'
  | 'ed25519'
  | 'secp256k1'
  | 'other'
  | 'unknown'
export const CURVES: readonly Curve[] = [
  'bn254',
  'bls12-381',
  'bls12-377',
  'pallas-vesta',
  'ed25519',
  'secp256k1',
  'other',
  'unknown'
]

export type Tech =
  | 'zk'
  | 'ring-signature'
  | 'tee'
  | 'fhe'
  | 'mpc'
  | 'coinjoin'
  | 'mimblewimble'
  | 'stealth-address'
export const TECHS: readonly Tech[] = [
  'zk',
  'ring-signature',
  'tee',
  'fhe',
  'mpc',
  'coinjoin',
  'mimblewimble',
  'stealth-address'
]

/** A project's handling of the risk. It is tracked apart from the risk class: a plan changes nothing. */
export type Mitigation =
  | 'no-response'
  | 'investigating'
  | 'upgrade-planned'
  | 'upgrade-in-progress'
  | 'migration-required'
  /** A second check that does not use the curve stops a forged proof from moving funds on its own */
  | 'partially-mitigated'
  | 'resolved'

/** The fix-progress order: no way out first, done last */
export const MITIGATIONS: readonly Mitigation[] = [
  'migration-required',
  'no-response',
  'investigating',
  'upgrade-planned',
  'upgrade-in-progress',
  'partially-mitigated',
  'resolved'
]

/** Zcash's shielded pools as ZecStats reports them */
export type ZcashPool = 'sprout' | 'sapling' | 'orchard' | 'ironwood'
export const ZCASH_POOLS: readonly ZcashPool[] = ['sprout', 'sapling', 'orchard', 'ironwood']

/** Where an entry's private value comes from */
export type Valuation =
  /** The protocol's TVL on DefiLlama */
  | { readonly method: 'defillama'; readonly slug: string }
  /** A privacy coin at full market cap: circulating supply × price, from CoinGecko */
  | { readonly method: 'coingecko-mcap'; readonly id: string }
  /** A Zcash shielded pool: its ZEC balance × the ZEC price, from ZecStats */
  | { readonly method: 'zecstats'; readonly pool: ZcashPool }
  /** No verifiable figure yet: the row shows N/A and stays out of every total */
  | { readonly method: 'none'; readonly reason: string }

export interface Source {
  readonly label: string
  readonly url: string
}

/** What an official post says about the project's own exposure */
export type Stance = 'affected' | 'not-affected' | 'investigating' | 'mitigation-planned' | 'other'

export interface PostRef {
  /** An x.com status link */
  readonly url: string
  readonly stance: Stance
}

/** An official post as X's oEmbed endpoint returned it (posts.ts) */
export interface Post {
  readonly url: string
  readonly author: string
  readonly handle: string
  /** YYYY-MM-DD */
  readonly date: string
  readonly text: string
}

export interface Entry {
  /** Unique, kebab-case; also the row's anchor */
  readonly id: string
  readonly name: string
  readonly symbol: string | null
  /** The pool or version this row covers, when a project has several with different cryptography */
  readonly pool: string | null
  readonly category: Category
  /** As DefiLlama spells them, main chain first */
  readonly chains: readonly string[]
  readonly tech: readonly Tech[]
  readonly proofSystem: string | null
  readonly curves: readonly Curve[]
  readonly risk: RiskClass
  /** Whether it uses the curve in its risk class at all */
  readonly curveDependency: boolean | null
  /** Whether the safety of the funds rests on it */
  readonly fundExposure: boolean | null
  /** Whether the privacy of its users rests on it */
  readonly privacyExposure: boolean | null
  readonly upgradeable: 'yes' | 'no' | 'partial' | 'unknown'
  readonly upgradeNote: string | null
  readonly status: 'live' | 'sunset' | 'not-launched' | 'unknown'
  /** One plain sentence: which part uses which curve, and what it protects */
  readonly why: string
  readonly mitigation: Mitigation | null
  readonly valuation: Valuation
  /** The entry whose value already includes this one's (a front end, wrapper or bridge) */
  readonly duplicateOf?: string
  readonly site: string | null
  /** The project's X handle, without the @ */
  readonly x: string | null
  readonly sources: readonly Source[]
  /** The project's official posts about the BN254 warning, newest first */
  readonly posts: readonly PostRef[]
  /** When the classification was last checked against its sources, YYYY-MM-DD */
  readonly lastVerified: string
}

interface SourceStamp {
  /** When the figures were read, ISO 8601 */
  readonly fetchedAt: string
  readonly url: string
}

export interface ProtocolFigures {
  readonly tvl: number
  /** Percent */
  readonly change1d: number | null
  readonly change7d: number | null
}

export interface CoinFigures {
  readonly price: number
  readonly marketCap: number | null
  /** Percent */
  readonly change24h: number | null
  readonly change7d: number | null
}

export interface PoolFigures {
  /** Shielded ZEC */
  readonly zec: number
  /** Change in shielded ZEC over a day and a week */
  readonly change1d: number | null
  readonly change7d: number | null
}

export interface DefiLlamaData extends SourceStamp {
  readonly protocols: Readonly<Record<string, ProtocolFigures>>
}

export interface CoinGeckoData extends SourceStamp {
  readonly coins: Readonly<Record<string, CoinFigures>>
}

export interface ZecStatsData extends SourceStamp {
  /** When ZecStats last read the chain, ISO 8601 */
  readonly updatedAt: string
  readonly height: number
  readonly priceUsd: number
  /** Percent */
  readonly priceChange24h: number | null
  readonly pools: Readonly<Record<ZcashPool, PoolFigures>>
}

/** A protocol's net flow since the EF advisory, from its token balances on DefiLlama */
export interface FlowFigures {
  /** USD at today's prices: balances before the advisory less balances now; below 0 is net inflow */
  readonly netWithdrawn: number
  /** The DefiLlama daily figure the balances are compared with, ISO 8601 */
  readonly from: string
  /** DefiLlama's latest figure, ISO 8601 */
  readonly to: string
}

export interface FlowsData extends SourceStamp {
  /** The advisory the flows are counted from, ISO 8601 */
  readonly since: string
  readonly protocols: Readonly<Record<string, FlowFigures>>
}

/** PQ Tracker's stage scale (pqtracker.xyz/method), research first */
export type PqStage =
  | 'research'
  | 'draft-spec'
  | 'devnet'
  | 'public-testnet'
  | 'mainnet'
  | 'default'
export const PQ_STAGES: readonly PqStage[] = [
  'research',
  'draft-spec',
  'devnet',
  'public-testnet',
  'mainnet',
  'default'
]

/**
 * Where one part of a chain stands: a stage, nothing to replace ('not-applicable', as with proof
 * of work, which PQ Tracker shows as already post-quantum for consensus), or a layer 2 part that
 * changes only when Ethereum does ('follows-l1')
 */
export type PqPart = PqStage | 'not-applicable' | 'follows-l1'

/** The eight parts of a chain PQ Tracker grades, in its order */
export type PqMetric =
  | 'accounts'
  | 'consensus'
  | 'legacy'
  | 'apps'
  | 'data'
  | 'proofs'
  | 'bridges'
  | 'network'
export const PQ_METRICS: readonly PqMetric[] = [
  'accounts',
  'consensus',
  'legacy',
  'apps',
  'data',
  'proofs',
  'bridges',
  'network'
]

/** A source PQ Tracker cites for a chain */
export interface PqSource {
  readonly label: string
  readonly url: string
  /** YYYY-MM-DD, when the source gives one */
  readonly date: string | null
}

/** A chain's post-quantum progress, as PQ Tracker grades it */
export interface PqChain {
  /** PQ Tracker's id, also its page: pqtracker.xyz/chains/<id>/ */
  readonly id: string
  readonly name: string
  readonly symbol: string
  readonly layer: 'L1' | 'L2'
  /** Where each part stands; accounts is whether users can move funds to post-quantum signatures */
  readonly parts: Readonly<Record<PqMetric, PqPart>>
  /** The post-quantum signature schemes the chain has chosen or proposed */
  readonly schemes: readonly string[]
  readonly next: {
    readonly label: string | null
    readonly date: string | null
    /** What the milestone is meant to deliver */
    readonly deliverable: string | null
  }
  /** What a user can do about quantum risk on the chain today */
  readonly usable: string | null
  /** Where the chain's post-quantum work is heading */
  readonly direction: string | null
  /** The first few sources PQ Tracker cites; its chain page has the rest */
  readonly sources: readonly PqSource[]
  /** When PQ Tracker last checked the chain against its primary sources, YYYY-MM-DD */
  readonly checked: string
}

export interface PqData extends SourceStamp {
  /** When PQ Tracker generated its file, ISO 8601 */
  readonly generatedAt: string
  readonly chains: readonly PqChain[]
}

/** Whether Noir's install channels have Quantum-Safe ZEC (Bonsai) on Mainnet, from its RPC registry */
export interface BonsaiFlags extends SourceStamp {
  readonly chromeStore: boolean
  readonly nonStore: boolean
}

/** Everything the dashboard reads from outside, as served by the privacy-data Worker */
export interface MarketDocument {
  readonly version: 1
  readonly generatedAt: string
  readonly defillama: DefiLlamaData | null
  readonly coingecko: CoinGeckoData | null
  readonly zecstats: ZecStatsData | null
  readonly flows: FlowsData | null
  /** Absent from documents saved before the post-quantum section */
  readonly pq?: PqData | null
  readonly bonsai?: BonsaiFlags | null
}

/** What the market document has to cover for the registry's valuations */
export interface MarketNeeds {
  readonly defillama: readonly string[]
  readonly coingecko: readonly string[]
  readonly zecstats: boolean
  /** DefiLlama slugs of the BN254 entries, whose flows since the EF advisory are tracked */
  readonly flows: readonly string[]
}
