import type { ReactNode } from 'react'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { ChainSelector } from '@/popup/components/common/ChainSelector'
import { ShieldProviderDialog } from '@/popup/components/portfolio/ShieldProviderPicker'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { SwapToken } from '@/services/swap/intents/intents-api'
import type { ShieldReceiveFormState } from '../hooks/use-form'
import { ShieldReceiveTokenList } from './token-list'

export function ReceivePickers({
  form,
  account,
  catalogTokens,
  catalogError
}: {
  readonly form: ShieldReceiveFormState
  readonly account: AccountNetworksView
  readonly catalogTokens: readonly SwapToken[]
  readonly catalogError: ReactNode
}) {
  return (
    <>
      <TokenSelectorDialog
        open={form.picker === 'token'}
        onOpenChange={open => !open && form.closePicker()}
      >
        <ShieldReceiveTokenList
          tokens={form.orderedTokens}
          loading={form.catalog.loading}
          status={catalogError}
          selectedId={form.token?.id}
          onSelect={form.selectToken}
        />
      </TokenSelectorDialog>
      <ChainSelector
        open={form.picker === 'network'}
        onOpenChange={open => !open && form.closePicker()}
        options={form.networks.map(item => ({
          id: item.id,
          name: item.displayName,
          icon: resolveChainIconAlias(item.family, item.displayName, item.id)
        }))}
        selectedId={form.chain?.id}
        onSelect={form.selectNetwork}
      />
      <ShieldProviderDialog
        open={form.picker === 'provider'}
        onClose={form.closePicker}
        selected={form.route?.provider ?? null}
        available={{
          'zcash-shield': form.providerRoutes.some(item => item.provider === 'zcash-shield'),
          'near-confidential': form.providerRoutes.some(
            item => item.provider === 'near-confidential'
          )
        }}
        onSelect={form.selectProvider}
        networks={account.networks.map(item => item.chain)}
        tokens={catalogTokens}
      />
    </>
  )
}
