/**
 * What happened on the day of the BN254 warning, for the warning section at the bottom of
 * /privacy. Each line sums up a public statement in our own words and links to it; the times come
 * from the posts (UTC). Add a line when a tracked project answers, with its post in the registry.
 */
export interface TimelineItem {
  /** ISO 8601, UTC */
  readonly at: string
  readonly who: string
  readonly what: string
  readonly url: string
}

export const TIMELINE: readonly TimelineItem[] = [
  {
    at: '2026-12-06T14:12:00Z',
    who: 'Ethereum Foundation',
    what: 'Warns that BN254 should be treated as insecure, even against classical attackers. Ethereum L1 is not at risk; Tornado Cash, RAILGUN and Privacy Pools are named.',
    url: 'https://blog.ethereum.org/en/2026/12/06/bn254-security-warning'
  },
  {
    at: '2026-12-06T15:38:04Z',
    who: 'RAILGUN',
    what: 'Says no vulnerability has been shown, and that RAILGUN has an upgrade path ready if a practical attack is ever verified.',
    url: 'https://x.com/RAILGUN_Project/status/2129601273343402406'
  },
  {
    at: '2026-12-06T16:44:56Z',
    who: 'RAILGUN',
    what: 'Adds that v2 is upgradable and v3 is modular, so it can adopt newer proving systems as they mature.',
    url: 'https://x.com/RAILGUN_Project/status/2129618103109587330'
  },
  {
    at: '2026-12-06T17:28:54Z',
    who: 'Privacy Pools',
    what: 'Confirms it relies on BN254, says no funds have been touched and past privacy is safe, and that work on v2’s cryptography has started.',
    url: 'https://x.com/0xprivacypools/status/2129629164882006054'
  },
  {
    at: '2026-12-06T18:35:05Z',
    who: 'Umbra Privacy',
    what: 'Says it has spent the past month preparing for this, is on schedule, and Umbra remains fully functional.',
    url: 'https://x.com/UmbraPrivacy/status/2129645821046223028'
  },
  {
    at: '2026-12-06T19:35:40Z',
    who: 'Aztec Labs',
    what: 'Says funds on zk.money were already protected by Oxide, a second check besides the proof, and open-sources Oxide.',
    url: 'https://x.com/AztecLabs_/status/2129661069895336125'
  }
]
