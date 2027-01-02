import { useTranslation } from '@/i18n'
import { Tooltip } from '@/popup/components/ui/tooltip'

import { HistoryExternalIcon } from '../icons/history-external'
import { HistoryFailedIcon } from '../icons/history-failed'
import { HistoryLoadingIcon } from '../icons/history-loading'

type HistoryItemProps = {
  title: string
  chain?: string | null
  token?: string | null
  amount: string
  detail: string
  date: string
  loading?: boolean
  failed?: boolean
  failureReason?: string
  explorerUrl?: string
}

export function GasStationHistoryItem({
  title,
  chain,
  token,
  amount,
  detail,
  date,
  loading = false,
  failed = false,
  failureReason = '',
  explorerUrl = ''
}: HistoryItemProps) {
  const { t } = useTranslation()
  const marked = loading || failed
  const showFailureReason = failed && Boolean(failureReason)
  const showChain = chain && chain.trim().toLowerCase() !== token?.trim().toLowerCase()
  const item = (
    <li
      className="wallet-interactive relative -mx-1 flex h-[74px] flex-col justify-center gap-2 rounded-md border-b border-white/[0.08] px-[7px] text-sm font-medium leading-[18px] hover:bg-white/[0.05] active:bg-white/10"
      tabIndex={showFailureReason ? 0 : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={`min-w-0 truncate ${
            loading ? 'pl-[19px] text-[#6284F5]' : failed ? 'pl-[19px] text-danger' : ''
          }`}
        >
          {title}
          {showChain ? <span className="text-[#8B8E93]">{` · ${chain.toUpperCase()}`}</span> : null}
        </span>
        <span className="shrink-0">{amount}</span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[#A7A9AF]">
        <span className="min-w-0 truncate">{detail}</span>
        <span className="flex shrink-0 items-center gap-1">
          {date}
          {explorerUrl ? (
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('gasStation.viewOnExplorer')}
              className="inline-flex text-[#A7A9AF] hover:text-white"
            >
              <HistoryExternalIcon />
            </a>
          ) : null}
        </span>
      </div>
      {marked && (
        <span
          className={`absolute left-1 top-[17px] ${loading ? 'text-[#6284F5]' : 'text-danger'}`}
          role="status"
          aria-label={
            loading
              ? t('gasStation.loadingTransaction')
              : showFailureReason
                ? t('gasStation.failedTransactionReason', { reason: failureReason })
                : t('gasStation.failedTransaction')
          }
        >
          {loading ? <HistoryLoadingIcon /> : <HistoryFailedIcon />}
        </span>
      )}
    </li>
  )

  if (!showFailureReason) return item

  return (
    <Tooltip
      content={failureReason}
      side="top"
      sideOffset={6}
      className="rounded-md bg-[#313141] px-2 py-1.5 text-xs font-normal leading-[18px] text-white"
    >
      {item}
    </Tooltip>
  )
}
