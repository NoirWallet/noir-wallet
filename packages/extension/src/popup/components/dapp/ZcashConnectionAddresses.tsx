import { formatSortAddress } from '@/lib/format'
import type { ZcashProviderAddresses } from '@/types/wallet'
import { ZcashFundingBadge } from '../zcash/ZcashFundingBadge'

export function ZcashConnectionAddresses({ addresses }: { addresses: ZcashProviderAddresses }) {
  return (
    <div className="mt-1.5 space-y-1">
      {(['bonsai', 'shielded', 'transparent'] as const).map(source => {
        const address = addresses[source]
        if (!address) return null
        return (
          <div key={source} className="flex items-center gap-2">
            <ZcashFundingBadge source={source} />
            <span
              title={address}
              className="flex-1 truncate font-mono text-[11px] text-muted-foreground"
            >
              {formatSortAddress(address)}
            </span>
          </div>
        )
      })}
    </div>
  )
}
