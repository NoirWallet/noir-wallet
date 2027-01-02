import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { presentError } from '@/lib/errors'
import { AmountDisplay } from '../common/AmountDisplay'
import { InlineError } from '../common/InlineError'
import { Button } from '../ui/button'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { DAppRequestHeader } from './ApprovalRequestPresentation'
import { formatSortAddress } from '@/lib/format'
import {
  formatEvmGasFundingAmount,
  loadEvmGasFundingPreview,
  parseEvmGasFundingDetails,
  type EvmGasFundingPreview
} from '@/services/send/evm-gas-funding'
import { buildPrivateGasFundingPath } from '@/services/send/evm-send-routing'

interface EvmGasFundingApprovalProps {
  readonly data: unknown
  readonly requestId: string | null
  readonly walletId: string | null
  readonly accountId: string | null
  readonly accountLoading: boolean
  readonly onRefreshAccount: () => void
  readonly site: DAppSite
  readonly fundingComplete: boolean
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
  readonly onFund: (path: string) => void
}

export function EvmGasFundingApproval(props: EvmGasFundingApprovalProps) {
  const { t } = useTranslation()
  const details = parseEvmGasFundingDetails(props.data)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{
    scope: string
    preview: EvmGasFundingPreview | null
  } | null>(null)
  const scope = JSON.stringify([props.requestId, props.walletId, props.accountId, details, attempt])
  useEffect(() => {
    if (!details || !props.walletId || !props.accountId || props.fundingComplete) return
    let cancelled = false
    void loadEvmGasFundingPreview(details, { walletId: props.walletId, accountId: props.accountId })
      .then(preview => {
        if (!cancelled) setLoaded({ scope, preview })
      })
      .catch(() => {
        if (!cancelled) setLoaded({ scope, preview: null })
      })
    return () => {
      cancelled = true
    }
  }, [scope, props.fundingComplete])

  const preview =
    loaded?.scope === scope
      ? (loaded.preview ?? {
          publicBalanceRaw: null,
          suggestedOutputRaw: null,
          error: t('dapp.gasCheckFailed')
        })
      : null
  const hasAccount = Boolean(props.walletId && props.accountId)
  const loading =
    !props.fundingComplete &&
    details !== null &&
    (hasAccount ? preview === null : props.accountLoading)
  const error =
    details === null
      ? t('dapp.gasUnavailable')
      : !props.fundingComplete && !hasAccount && !props.accountLoading
        ? t('dapp.gasAccountFailed')
        : preview?.error
          ? presentError(preview.error, t, t('dapp.gasCheckFailed'))
          : null
  const format = (raw: string | null) =>
    details ? formatEvmGasFundingAmount(raw, details.decimals) : null
  const hasEstimate = details !== null && BigInt(details.maximumGasCostRaw) > 0n
  const canFund =
    details !== null && preview !== null && !preview.error && preview.suggestedOutputRaw !== null

  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => props.onDecision(false)}
            disabled={props.isLoading}
            size="lg"
          >
            {t('dapp.reject')}
          </Button>
          <Button
            className="flex-1"
            size="lg"
            isLoading={loading}
            disabled={
              props.isLoading ||
              !details ||
              !props.requestId ||
              (!props.fundingComplete && !canFund)
            }
            onClick={() => {
              if (props.fundingComplete) {
                props.onDecision(true)
              } else if (details && props.requestId && canFund && preview?.suggestedOutputRaw) {
                props.onFund(
                  buildPrivateGasFundingPath({
                    chainId: details.chainId,
                    nativeAssetId: details.nativeAssetId,
                    requestId: props.requestId,
                    minimumOutputRaw: details.shortfallRaw,
                    suggestedOutputRaw: preview.suggestedOutputRaw
                  })
                )
              }
            }}
          >
            {t(props.fundingComplete ? 'common.continue' : 'dapp.fundGas')}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <DAppRequestHeader
          {...props.site}
          action={t(props.fundingComplete ? 'dapp.gasAdded' : 'dapp.fundIncognito')}
        />
        {details && (
          <section className="overflow-hidden rounded-2xl border border-border bg-card/35">
            <div className="flex items-center gap-3 border-b border-border px-4 py-3.5">
              <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Icon icon="noir:private-assets" width={20} height={20} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium">{t('account.incognitoAccount')}</p>
                <p className="truncate font-mono text-xs text-muted" title={details.privateAddress}>
                  {formatSortAddress(details.privateAddress)}
                </p>
              </div>
            </div>
            {!props.fundingComplete && (
              <div className="space-y-3 px-4 py-3.5 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('dapp.currentGas')}</span>
                  <span className="font-sans tabular-nums">
                    <AmountDisplay value={format(details.availableRaw)} symbol={details.symbol} />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('dapp.maximumGas')}</span>
                  <span className="font-sans tabular-nums">
                    <AmountDisplay
                      value={hasEstimate ? format(details.maximumGasCostRaw) : null}
                      symbol={details.symbol}
                      profile="fee"
                    />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('dapp.publicBalance')}</span>
                  <span className="font-sans tabular-nums">
                    <AmountDisplay
                      value={format(preview?.publicBalanceRaw ?? null)}
                      symbol={details.symbol}
                    />
                  </span>
                </div>
                {hasEstimate && (
                  <div className="flex justify-between gap-3 font-medium">
                    <span>{t('dapp.minimum')}</span>
                    <span className="font-sans text-primary tabular-nums">
                      <AmountDisplay value={format(details.shortfallRaw)} symbol={details.symbol} />
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-3 font-medium">
                  <span>{t('dapp.suggested')}</span>
                  <span className="font-sans text-primary tabular-nums">
                    <AmountDisplay
                      value={format(preview?.suggestedOutputRaw ?? null)}
                      symbol={details.symbol}
                    />
                  </span>
                </div>
              </div>
            )}
          </section>
        )}
        {error && (
          <InlineError
            message={error}
            onRetry={
              details
                ? () => {
                    if (!hasAccount) props.onRefreshAccount()
                    else setAttempt(value => value + 1)
                  }
                : undefined
            }
            retrying={loading}
          />
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
