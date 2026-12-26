import { formatShieldSymbol } from '@/lib/format'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { ShieldReceiveToken } from '@/services/confidential/shield-receive'

export function ReceiveTokenIcon({ token }: { readonly token: ShieldReceiveToken }) {
  return token.id === 'native-zec' ? (
    <ChainIcon chain="zcash" width={32} height={32} showTooltip={false} />
  ) : (
    <TokenIcon
      assetId={token.routes[0]?.assetId}
      symbol={formatShieldSymbol(token.symbol)}
      icon={token.iconUrl}
      size={32}
    />
  )
}
