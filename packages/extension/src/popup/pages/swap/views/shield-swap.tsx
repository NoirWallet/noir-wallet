import { memo, useRef } from 'react'
import { ConfidentialActivityView } from '@/popup/components/transaction/ConfidentialActivitySheet'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { needsShieldHardwareTab } from '@/popup/pages/shield/client/hardware-tab'
import { useShieldSwap, type ShieldSwapProps } from '../hooks/use-shield-swap'
import { ShieldSwapFormView } from './shield-swap-form'
import { ShieldSwapReviewView } from './shield-swap-review'

export function ShieldSwap(props: ShieldSwapProps) {
  const scopeKey = `${props.network}:${props.walletId ?? ''}:${props.accountId ?? ''}`
  const inactiveProps = useRef<{ scopeKey: string; props: ShieldSwapProps } | null>(null)
  if (props.active) inactiveProps.current = { scopeKey, props: { ...props, active: false } }
  // Keep the Shield draft mounted, but stop catalog updates from recalculating its hidden form.
  const formProps =
    props.active || inactiveProps.current?.scopeKey !== scopeKey
      ? props
      : inactiveProps.current.props
  return <MemoShieldSwapForm key={scopeKey} {...formProps} />
}

function ShieldSwapForm(props: ShieldSwapProps) {
  const model = useShieldSwap(props)
  if (model.review.activeActivity) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ConfidentialActivityView
          plan={model.review.activeActivity.plan}
          display={model.review.activeActivity.display}
          onDone={model.review.finishActivity}
          onViewActivity={model.review.viewActivity}
        />
      </div>
    )
  }
  if (model.activeAccount && !model.canManageNear) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TransactionNotice
          className="mx-4 mt-6"
          tone="muted"
          message="Shield unavailable for this account"
        />
      </div>
    )
  }
  if (props.active && model.canManageNear && needsShieldHardwareTab(model.hardware)) {
    const query = new URLSearchParams({
      balanceDomain: 'shield',
      provider: 'near-confidential',
      shieldZecSource: 'intents'
    })
    if (model.account) {
      query.set('sourceWalletId', model.account.walletId)
      query.set('sourceAccountId', model.account.accountId)
    }
    if (model.preferredSourceId) query.set('source', model.preferredSourceId)
    if (model.preferredDestinationId) query.set('destination', model.preferredDestinationId)
    if (model.nativeZecDestination) query.set('nativeZecDestination', model.nativeZecDestination)
    return <ShieldHardwareTabNotice path={`/swap?${query}`} />
  }
  if (model.review.prepared) return <ShieldSwapReviewView model={model} />
  return <ShieldSwapFormView model={model} onRefreshPortfolio={props.onRefreshPortfolio} />
}

const MemoShieldSwapForm = memo(ShieldSwapForm)
