import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { formatShieldSymbol } from '@/lib/format'
import providerPlaceholder from '@/images/figma-receive-provider.svg'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { PageHeader } from '@/popup/components/common/PageHeader'
import {
  ShieldReceiveAddress,
  ShieldReceiveAddressSkeleton
} from '@/popup/components/portfolio/ShieldReceiveAddress'
import { SHIELD_PROVIDERS, ShieldProviderLogo } from '@/popup/components/portfolio/shield-providers'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '@/services/account/account-networks-client'
import type { Network } from '@/types/wallet'
import { FormSkeleton } from './components/form-skeleton'
import { FieldContent, fieldClass } from './components/field'
import { ReceivePickers } from './components/pickers'
import { ReceiveTokenIcon } from './components/token-icon'
import { useForm } from './hooks/use-form'
import type { ShieldReceiveScope } from './hooks/use-scope'
import type { ShieldReceiveEntry } from './route'

export function PageShell({ scope }: { readonly scope: ShieldReceiveScope }) {
  const { t } = useTranslation()
  return (
    <div className="page-container" data-wallet-mode="shield">
      <PageHeader title={t('portfolio.receive')} showBack />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5">
        <div className="mx-auto w-full max-w-[440px]">
          {scope.kind === 'ready' ? (
            <ShieldReceiveForm
              key={scope.formKey}
              account={scope.account}
              accountCatalog={scope.accountCatalog}
              network={scope.network}
              entry={scope.entry}
              onBack={scope.onBack}
            />
          ) : scope.kind === 'changed' ? (
            <TransactionNotice tone="muted" message={t('portfolio.receiveAccountChanged')} />
          ) : scope.kind === 'loading' ? (
            <FormSkeleton />
          ) : (
            <TransactionNotice
              message={t('portfolio.accountLoadFailed')}
              onRetry={() => void scope.refresh()}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function ShieldReceiveForm({
  account,
  accountCatalog,
  network,
  entry,
  onBack
}: {
  readonly account: AccountNetworksView
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly network: Network
  readonly entry: ShieldReceiveEntry
  readonly onBack: () => void
}) {
  const { t } = useTranslation()
  const form = useForm({ account, network, entry, onBack })
  const catalogError = form.catalog.error ? (
    <TransactionNotice message={t('portfolio.nearTokensFailed')} onRetry={form.catalog.retry} />
  ) : null

  return (
    <>
      <div className="space-y-2.5 pt-[14px]">
        <button
          type="button"
          aria-haspopup="dialog"
          className={fieldClass}
          onClick={() => form.setPicker('token')}
        >
          <FieldContent
            icon={form.token && <ReceiveTokenIcon token={form.token} />}
            placeholderIcon={<Icon icon="lucide:coins" width={16} />}
            label={t(form.token ? 'portfolio.token' : 'common.selectToken')}
            value={form.token ? formatShieldSymbol(form.token.symbol) : undefined}
          />
        </button>
        <button
          type="button"
          aria-label={t('portfolio.network')}
          aria-haspopup="dialog"
          className={fieldClass}
          disabled={form.networks.length === 0}
          onClick={() => form.setPicker('network')}
        >
          <FieldContent
            label={t(form.chain ? 'portfolio.network' : 'common.selectNetwork')}
            value={form.chain?.displayName}
            placeholderIcon={<Icon icon="lucide:globe" width={16} />}
            icon={
              form.chain && (
                <ChainIcon
                  chain={resolveChainIconAlias(
                    form.chain.family,
                    form.chain.displayName,
                    form.chain.id
                  )}
                  width={32}
                  height={32}
                  showTooltip={false}
                />
              )
            }
          />
        </button>
        <button
          type="button"
          aria-label={t('portfolio.shieldProvider')}
          aria-haspopup="dialog"
          className={fieldClass}
          disabled={form.providerRoutes.length === 0}
          onClick={() => form.setPicker('provider')}
        >
          <FieldContent
            label={t('portfolio.shieldProvider')}
            value={form.route ? SHIELD_PROVIDERS[form.route.provider].detailName : undefined}
            placeholderIcon={<img src={providerPlaceholder} alt="" width={15} height={16} />}
            icon={form.route && <ShieldProviderLogo provider={form.route.provider} size={32} />}
          />
        </button>
        {catalogError ??
          (form.catalog.loading && !form.token ? (
            <ShieldReceiveAddressSkeleton />
          ) : !form.catalog.loading && form.tokens.length === 0 ? (
            <TransactionNotice tone="muted" message={t('portfolio.noShieldReceive')} />
          ) : !form.catalog.loading && !form.selection && entry.assetId && !form.token ? (
            <TransactionNotice tone="muted" message={t('portfolio.noShieldToken')} />
          ) : null)}
      </div>
      {form.route && (
        <ShieldReceiveAddress
          key={form.route.id}
          inline
          enabled
          provider={form.route.provider}
          network={network}
          account={account}
          accountCatalog={accountCatalog}
          asset={form.route.provider === 'near-confidential' ? form.route.asset : null}
          zcashAddress={form.route.provider === 'zcash-shield' ? form.route.address : undefined}
          slippageBps={form.slippageBps}
        />
      )}
      <ReceivePickers
        form={form}
        account={account}
        catalogTokens={form.catalog.tokens}
        catalogError={catalogError}
      />
    </>
  )
}
