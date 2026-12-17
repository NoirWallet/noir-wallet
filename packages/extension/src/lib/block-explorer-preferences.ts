import {
  BLOCK_EXPLORER_GROUPS,
  DEFAULT_BLOCK_EXPLORER_PREFERENCES,
  type BlockExplorerChain,
  type BlockExplorerOption,
  type BlockExplorerPreferences
} from '@/config/block-explorers'
import { ZECBLOCK_PRIVATE_URL } from '@/config/networks'

export function formatBlockExplorerLink(baseUrl: string, path: string, identifier: string): string {
  const url = new URL(baseUrl)
  if (url.origin === ZECBLOCK_PRIVATE_URL) {
    if (path === 'tx') {
      const txid = identifier.replace(/^0x/i, '')
      return /^[a-f\d]{64}$/i.test(txid) ? `${url.origin}/#tx=${txid.toLowerCase()}` : ''
    }
    if (
      path === 'address' &&
      /^(?:t[13][1-9A-HJ-NP-Za-km-z]{33}|tu1[02-9ac-hj-np-z]{20,120})$/.test(identifier)
    ) {
      return `${url.origin}/#address=${identifier}`
    }
    return ''
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path}/${encodeURIComponent(identifier)}`
  return url.toString()
}

const blockExplorerOptionsByChain = BLOCK_EXPLORER_GROUPS.reduce(
  (acc, group) => {
    acc[group.chain] = group.options
    return acc
  },
  {} as Record<BlockExplorerChain, BlockExplorerOption[]>
)

let activeBlockExplorerPreferences: BlockExplorerPreferences = {
  ...DEFAULT_BLOCK_EXPLORER_PREFERENCES
}

export function setActiveBlockExplorerPreferences(preferences?: Partial<BlockExplorerPreferences>) {
  activeBlockExplorerPreferences = {
    ...DEFAULT_BLOCK_EXPLORER_PREFERENCES,
    ...preferences
  }
}

export function getBlockExplorerBaseUrl(chain: BlockExplorerChain): string {
  return getActiveBlockExplorerOption(chain)?.baseUrl || ''
}

export function getBlockExplorerTransactionPath(chain: BlockExplorerChain): string {
  return getActiveBlockExplorerOption(chain)?.transactionPath || ''
}

function getActiveBlockExplorerOption(chain: BlockExplorerChain): BlockExplorerOption | undefined {
  const selectedId =
    activeBlockExplorerPreferences[chain] || DEFAULT_BLOCK_EXPLORER_PREFERENCES[chain]
  const selectedOption = blockExplorerOptionsByChain[chain]?.find(
    option => option.id === selectedId
  )
  const defaultOption = blockExplorerOptionsByChain[chain]?.find(
    option => option.id === DEFAULT_BLOCK_EXPLORER_PREFERENCES[chain]
  )

  return selectedOption || defaultOption
}
