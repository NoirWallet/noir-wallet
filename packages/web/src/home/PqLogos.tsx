import type { CSSProperties, ReactNode } from 'react'

/** The wallet's own icons (packages/extension, config/icons.ts) for chains that are not built-in networks */
const ICON_FILES: Readonly<Record<string, string>> = {
  avalanche: 'avalanche.svg',
  'x-layer': 'xlayer.svg',
  monad: 'monad.svg',
  optimism: 'optimism.svg',
  hyperevm: 'hyperliquid.svg',
  gnosis: 'gnosis.svg',
  plasma: 'plasma.svg',
  berachain: 'berachain.svg',
  sui: 'sui.svg',
  aptos: 'aptos.svg',
  tron: 'tron.svg',
  sonic: 'sonic.svg',
  'xrp-ledger': 'xrp.svg',
  dogecoin: 'doge.svg',
  cardano: 'cardano.svg',
  stellar: 'stellar.svg',
  'bitcoin-cash': 'bitcoin-cash.svg',
  litecoin: 'litecoin.svg',
  ton: 'ton.svg',
  hedera: 'hedera.svg',
  cronos: 'cronos.svg',
  algorand: 'algorand.svg',
  celestia: 'celestia.svg',
  celo: 'celo.svg',
  cosmos: 'cosmos.svg',
  dash: 'dash.svg',
  filecoin: 'filecoin.svg',
  injective: 'injective.svg',
  ink: 'ink.svg',
  kaia: 'kaia.svg',
  linea: 'linea.svg',
  mantle: 'mantle.svg',
  polkadot: 'polkadot.svg',
  rootstock: 'rootstock.svg',
  sei: 'sei.svg',
  stacks: 'stacks.svg',
  starknet: 'starknet.svg',
  tezos: 'tezos.svg',
  unichain: 'unichain.svg',
  'world-chain': 'world-chain.svg',
  zksync: 'zksync.svg'
}

/** Simplified marks for the other chains, on a 40 by 40 disc */
const LOGOS: Readonly<Record<string, { readonly fill: string; readonly mark: ReactNode }>> = {
  zcash: {
    fill: '#f7b432',
    mark: (
      <>
        <path d="M18 6h4v4h7v3L17 26h12v4h-7v4h-4v-4h-7v-3l12-13H11v-4h7Z" fill="#111215" />
      </>
    )
  },
  ethereum: {
    fill: '#637fea',
    mark: (
      <>
        <path d="M20 4 10.8 20 20 25.4l9.2-5.4Z" />
        <path d="m20 4 9.2 16-9.2 5.4Z" fill="#c5d1ff" />
        <path d="M20 16 10.8 20l9.2 5.4 9.2-5.4Z" fill="#9caeec" />
        <path d="M20 16v9.4l-9.2-5.4Z" fill="#dce4ff" />
        <path d="M10.8 22 20 35.8 29.2 22 20 27.7Z" />
        <path d="M20 35.8 29.2 22 20 27.7Z" fill="#becdfb" />
      </>
    )
  },
  'bnb-chain': {
    fill: '#f4ba24',
    mark: (
      <>
        <path
          fill="#171713"
          d="m20 5 9 9-3.3 3.2L20 11.5l-5.7 5.7L11 14ZM5 20l3.3-3.3 3.3 3.3-3.3 3.3Zm11.6 0 3.4-3.4 3.4 3.4-3.4 3.4Zm11.8 0 3.3-3.3L35 20l-3.3 3.3ZM11 26l3.3-3.3 5.7 5.8 5.7-5.8L29 26l-9 9Z"
        />
      </>
    )
  },
  base: {
    fill: '#1758ff',
    mark: (
      <>
        <path d="M7 21.5a13 13 0 1 0 0-3H24v3Z" />
      </>
    )
  },
  arbitrum: {
    fill: '#192d42',
    mark: (
      <>
        <path d="m20 4 14 8v16l-14 8-14-8V12Z" fill="#1d334b" stroke="#abc5de" strokeWidth="2" />
        <path d="m8 28 8-16h4L11 30Zm5 3 9-19h4L16 33Z" />
        <path d="m20 25 2-4 6 10-4 2Z" fill="#248ada" />
        <path d="m23 19 2-4.5 8 13-3.5 2Z" fill="#50a7e7" />
      </>
    )
  },
  polygon: {
    fill: '#8351ea',
    mark: (
      <>
        <path
          d="m20 20.5 8-4.7 6 3.5v7l-6 3.5-6-3.5v-3M20 20.5l-8 4.7-6-3.5v-7l6-3.5 6 3.5v3"
          fill="none"
          stroke="white"
          strokeWidth="3"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </>
    )
  },
  bitcoin: {
    fill: '#ff951b',
    mark: (
      <>
        <path
          d="M16 6v4m5-4v4M16 30v4m5-4v4M12 11h9q10 0 4 8 8 8-3 10H12m4-18v18m0-10h8"
          fill="none"
          stroke="#fff"
          strokeWidth="3.1"
          transform="rotate(14 20 20)"
        />
      </>
    )
  },
  near: {
    fill: '#f9fafb',
    mark: (
      <>
        <path
          d="M9 30V10q0-2 2-1l18 22q2 1 2-1V10q0-3-2-1l-6 7m-6 8-6 7q-2 2-2-1"
          fill="none"
          stroke="#0b0b0b"
          strokeWidth="3.3"
          strokeLinejoin="round"
        />
      </>
    )
  },
  solana: {
    fill: '#121217',
    mark: (
      <>
        <path fill="#41f4b6" d="M11 9h23l-5 5H6Z" />
        <path fill="#5ca3ec" d="M6 17.5h23l5 5H11Z" />
        <path fill="#9954f8" d="M11 26h23l-5 5H6Z" />
      </>
    )
  },
  monero: {
    fill: '#ff6600',
    mark: <path d="M6 27V22h6v-9l8 8 8-8v9h6v5h-9v-7l-5 5-5-5v7Z" />
  },
  canton: {
    fill: '#f3ff97',
    mark: <circle cx="20" cy="20" r="8.5" fill="none" stroke="#111215" strokeWidth="4.5" />
  },
  bittensor: {
    fill: '#f5f5f5',
    mark: (
      <path
        d="M11 11h18v3.8h-7v9.4c0 1.4.9 2 2.6 1.7v3.3c-4.2.8-6.6-.9-6.6-4.6v-9.8h-7Z"
        fill="#0b0b0b"
      />
    )
  },
  tempo: {
    fill: '#f9fafb',
    mark: <path d="M11 11h19l-1.6 4.6h-6.9L17.4 29h-5l4.1-13.4H9.4Z" fill="#0b0b0b" />
  },
  'robinhood-chain': {
    fill: '#ccff00',
    mark: (
      <>
        <path
          d="M12 33c1-10 5-18 12-24 3-1 6-1 7 0 1 5 0 9-2 12l-5 1 3 2c-3 4-7 5-11 5l-2 5Z"
          fill="#110e08"
        />
        <path d="M14 31c2-8 6-13 12-18" fill="none" stroke="#ccff00" strokeWidth="1.6" />
      </>
    )
  }
}

/** A steady colour for a chain without a mark, from its ID */
function hue(id: string): number {
  return [...id].reduce((sum, letter) => (sum * 17 + letter.charCodeAt(0)) % 360, 0)
}

export function Coin({ id, size = 24 }: { id: string; size?: number }) {
  const width = { '--d': `${size}px` } as CSSProperties
  const file = ICON_FILES[id]
  if (file) {
    return (
      <img
        className="pq-coin"
        style={width}
        src={`https://assets.zknoir.com/chain/${file}`}
        alt=""
        width={size}
        height={size}
        loading="lazy"
      />
    )
  }
  const logo = LOGOS[id]
  if (!logo) {
    return (
      <span
        className="pq-coin is-letter"
        style={{ ...width, background: `hsl(${hue(id)} 34% 25%)` }}
        aria-hidden="true"
      >
        {id.charAt(0).toUpperCase()}
      </span>
    )
  }
  return (
    <svg className="pq-coin" style={width} viewBox="0 0 40 40" fill="white" aria-hidden="true">
      <circle cx="20" cy="20" r="20" fill={logo.fill} />
      {logo.mark}
    </svg>
  )
}
