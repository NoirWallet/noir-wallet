import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { useWalletStore } from '@/store/wallet-store'
import { Tabs, TabsContent } from '@/popup/components/ui/tabs'
import { PageTabsList, PageTabsTrigger } from '@/popup/components/common/PageTabs'
import { Header } from './components/header'
import { AssetsPanel } from './components/assets-panel'
import { ActivityPanel } from './components/activity-panel'
import { Loading } from './components/loading'
import { Unavailable } from './components/unavailable'
import { useActions } from './hooks/use-actions'
import { useDetail } from './hooks/use-detail'
import { isReadyScope, useScope, type ReadyShieldProviderScope } from './hooks/use-scope'

export function ShieldProviderDetail() {
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  return <ShieldProviderContent key={`${currentNetwork}:${currentWalletId}:${currentAccountId}`} />
}

function ShieldProviderContent() {
  const scope = useScope()
  const detail = useDetail(scope)
  const actions = useActions(scope, detail)

  if (scope.kind === 'loading') return <Loading />
  if (!isReadyScope(scope) || !detail.providerAvailable) {
    return (
      <Unavailable
        manageKeysScope={scope.manageKeysScope}
        onManageKeys={actions.openManageKeys}
        onBack={actions.goUnavailableBack}
      />
    )
  }

  return <ProviderTabs scope={scope} detail={detail} actions={actions} />
}

function ProviderTabs({
  scope,
  detail,
  actions
}: {
  readonly scope: ReadyShieldProviderScope
  readonly detail: ReturnType<typeof useDetail>
  readonly actions: ReturnType<typeof useActions>
}) {
  const { t } = useTranslation()
  const [detailTab, setDetailTab] = useState<'assets' | 'activity'>('assets')

  return (
    <div className="page-container relative overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto pb-5">
        <Header
          scope={scope}
          detail={detail}
          onBack={actions.goBack}
          onAction={actions.openAction}
        />
        <Tabs
          value={detailTab}
          onValueChange={value => {
            if (value === 'assets' || value === 'activity') setDetailTab(value)
          }}
          className="gap-0"
        >
          <PageTabsList
            aria-label={t('portfolio.shieldAssets')}
            className="h-[50px] w-full border-y border-white/[0.08] px-5"
          >
            {(['assets', 'activity'] as const).map(tab => (
              <PageTabsTrigger key={tab} value={tab}>
                {t(tab === 'assets' ? 'portfolio.assets' : 'portfolio.activity')}
              </PageTabsTrigger>
            ))}
          </PageTabsList>
          <TabsContent value="assets" className="mt-0">
            <AssetsPanel
              scope={scope}
              detail={detail}
              onOpenAssetDetail={actions.openAssetDetail}
              onRefreshHardwareBalances={actions.refreshHardwareBalances}
              onEnableZcash={actions.enableZcash}
            />
          </TabsContent>
          <TabsContent
            value="activity"
            className="mt-0 pt-4"
            aria-label={t('portfolio.shieldActivity')}
          >
            <ActivityPanel
              scope={scope}
              detail={detail}
              onItemClick={item => void actions.handleActivityClick(item)}
            />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}
