import { useState } from 'react'
import { formatSortAddress } from '@/lib/format'
import { ChainSelector } from '@/popup/components/common/ChainSelector'
import { NetworkSelectorTrigger } from '@/popup/components/common/NetworkSelectorTrigger'
import type { GasStationChain } from '../api/endpoints'

interface GasStationWithdrawDestinationProps {
  chains: GasStationChain[]
  chain: GasStationChain | undefined
  onChainChange: (chain: string) => void
  destination: string
}

const chainLabels: Record<string, string> = {
  eth: 'Ethereum',
  bnb: 'BNB Chain',
  base: 'Base',
  arb: 'Arbitrum',
  op: 'Optimism',
  pol: 'Polygon',
  sol: 'Solana',
  near: 'NEAR'
}
const chainIcons: Record<string, string> = {
  bnb: 'bsc',
  arb: 'arbitrum',
  op: 'optimism',
  pol: 'polygon',
  sol: 'solana'
}

export function GasStationWithdrawDestination({
  chains,
  chain,
  onChainChange,
  destination
}: GasStationWithdrawDestinationProps) {
  const [networkOpen, setNetworkOpen] = useState(false)
  return (
    <section className="mt-[32px]">
      <div className="flex items-center justify-between gap-2 text-sm leading-[18px]">
        <span className="font-medium text-[#A7A9AF]">Send to</span>
        <NetworkSelectorTrigger
          name={chain ? (chainLabels[chain.chain] ?? chain.chain.toUpperCase()) : 'Select network'}
          icon={chain ? (chainIcons[chain.chain] ?? chain.chain) : undefined}
          iconSize={20}
          onSelect={() => setNetworkOpen(true)}
          ariaLabel="Select withdrawal network"
        />
      </div>
      <div
        className="mt-[9px] flex h-[54px] w-full items-center rounded-[10px] border border-white/10 bg-white/5 px-[14px] text-left text-base font-medium text-white"
        title={destination || undefined}
      >
        <span className="min-w-0 truncate font-mono text-sm">
          {destination ? formatSortAddress(destination) : '—'}
        </span>
      </div>
      <ChainSelector
        open={networkOpen}
        onOpenChange={setNetworkOpen}
        options={chains.map(item => ({
          id: item.chain,
          name: chainLabels[item.chain] ?? item.chain.toUpperCase(),
          icon: chainIcons[item.chain] ?? item.chain
        }))}
        selectedId={chain?.chain}
        onSelect={onChainChange}
        title="Select withdrawal network"
      />
    </section>
  )
}
