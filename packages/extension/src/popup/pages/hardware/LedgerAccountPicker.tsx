import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation, type MessageKey, type Translator } from '@/i18n'
import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { ChainIcon } from '../../components/common/ChainIcon'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Network } from '@/types'
import { formatBaseUnitDecimalAmount, formatDecimalAmount } from '@/lib/number-format'
import type { LedgerDerivationMode } from '@/core/wallet/ledger-derivation-path'
import type { LedgerPickerConstraint } from '@/core/wallet/ledger-aligned-account'
import {
  isLedgerDerivationIndex,
  isLedgerPageNumber,
  LEDGER_PAGE_COUNT,
  LEDGER_PAGED_INDEX_LIMIT,
  parseLedgerDerivationIndex,
  parseLedgerPageNumber,
  type LedgerDerivationIndex,
  type LedgerPageNumber
} from '@/core/wallet/ledger-account-page'
import {
  confirmLedgerPathText,
  ledgerDefaultDraft,
  ledgerPathFixed,
  ledgerPathEditorModel,
  stepLedgerPagedIndex,
  type LedgerPathDraft,
  type LedgerPathFixed,
  type LedgerPathTemplateId
} from '@/core/wallet/ledger-path-template'
import {
  LEDGER_PATH_MODES,
  type LedgerAccountCandidate,
  type LedgerSelectableFamily
} from '../../services/ledger-account-discovery-model'
import {
  ledgerAccountPreviewLabel,
  ledgerAccountPreviewNetworkName,
  type LedgerAccountPreview
} from '../../services/ledger-account-preview'
import {
  type LedgerNearBoundRow,
  type LedgerNearBoundState
} from '../../services/ledger-near-bound-accounts'

export interface LedgerPathCommit {
  readonly fixed: LedgerPathFixed
  readonly page: LedgerPageNumber
  readonly paged: LedgerDerivationIndex
  readonly reread: boolean
}

function templateIdFor(
  family: LedgerSelectableFamily,
  mode: LedgerDerivationMode,
  network: Network
): LedgerPathTemplateId | null {
  if (family === 'near' && mode === 'standard') return 'near'
  if (family === 'evm' && mode === 'ledger-live') return 'evm-ledger-live'
  if (family === 'evm' && mode === 'standard') return 'evm-standard'
  if (family === 'evm' && mode === 'legacy') return 'evm-legacy'
  if (family === 'zcash' && mode === 'standard') {
    return network === 'mainnet' ? 'zcash-mainnet' : 'zcash-testnet'
  }
  return null
}

function draftFor(
  family: LedgerSelectableFamily,
  mode: LedgerDerivationMode,
  network: Network,
  fixed: LedgerPathFixed | undefined,
  pagedIndex: number
): LedgerPathDraft | null {
  const templateId = templateIdFor(family, mode, network)
  if (!templateId || !isLedgerDerivationIndex(pagedIndex)) return null
  if (fixed?.templateId === templateId) {
    if (fixed.templateId === 'near' || fixed.templateId === 'evm-standard') {
      return { templateId: fixed.templateId, account: fixed.account, paged: pagedIndex }
    }
    return { templateId: fixed.templateId, paged: pagedIndex }
  }
  return ledgerDefaultDraft(templateId, pagedIndex)
}

function pathLabel(path: string): string {
  return path.startsWith('m/') ? path.slice(2) : path
}

function shortenAddress(address: string): string {
  if (address.length <= 24) return address
  return `${address.slice(0, 12)}…${address.slice(-10)}`
}

function previewLabel(t: Translator, preview?: LedgerAccountPreview): string {
  if (!preview) return t('common.loading')
  if (preview.status === 'unavailable') return t('hardware.unavailable')
  if (preview.used && (preview.balanceRaw === undefined || preview.decimals === undefined)) {
    return t('hardware.activityFound')
  }
  return ledgerAccountPreviewLabel(preview)
}

function nearBoundBalance(balanceYocto: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(balanceYocto)) return '—'
  const exact = formatBaseUnitDecimalAmount(balanceYocto, 24)
  return `${formatDecimalAmount(exact, { maximumFractionDigits: 6 })} NEAR`
}

function LedgerConstraintNotice(props: { readonly notice: string }) {
  const parts = props.notice.split(/(m\/[0-9']+(?:\/[0-9']+)*)/g)
  return (
    <p className="text-xs leading-5 text-foreground">
      {parts.map((part, index) =>
        part.startsWith('m/') ? (
          <span key={index} className="break-all font-mono">
            {part}
          </span>
        ) : (
          part
        )
      )}
    </p>
  )
}

function boundRows(state: LedgerNearBoundState): readonly LedgerNearBoundRow[] {
  if (state.status !== 'open') return []
  if (state.load.status === 'ready') return state.load.rows
  if (state.load.status === 'failed') return [state.load.implicit]
  return []
}

export function LedgerAccountPicker(props: {
  readonly family: LedgerSelectableFamily
  readonly network: Network
  readonly mode: LedgerDerivationMode
  readonly page: LedgerPageNumber
  readonly pagedIndex: LedgerDerivationIndex
  readonly fixed?: LedgerPathFixed
  readonly constraint: LedgerPickerConstraint
  readonly candidates: readonly LedgerAccountCandidate[]
  readonly selectedPath?: string
  readonly previews: Readonly<Record<string, LedgerAccountPreview>>
  readonly busy: boolean
  readonly busyMessage: string
  readonly error: string
  readonly duplicateMessage: string
  readonly nearBound: LedgerNearBoundState
  readonly onMode: (mode: LedgerDerivationMode) => void
  readonly onPage: (page: LedgerPageNumber) => void
  readonly onPathCommit: (commit: LedgerPathCommit) => void
  readonly onSelect: (candidate: LedgerAccountCandidate) => void
  readonly onRetryPreview: () => void
  readonly onToggleNearAccount: (accountId: string) => void
  readonly onRetryNearBound: () => void
}) {
  const { t } = useTranslation()
  const [pageText, setPageText] = useState(String(props.page))
  const [indexText, setIndexText] = useState(String(props.pagedIndex))
  const [indexError, setIndexError] = useState(false)
  const [editingPath, setEditingPath] = useState(false)
  const [pathText, setPathText] = useState('')
  const [pathError, setPathError] = useState<MessageKey | ''>('')
  const parsedPage = parseLedgerPageNumber(pageText)
  const parsedIndex = parseLedgerDerivationIndex(indexText)
  const modes = LEDGER_PATH_MODES[props.family]
  const indexLocked = props.constraint.kind === 'index-locked'
  const showMode = props.constraint.kind === 'free' && modes.length > 1
  const draft = draftFor(props.family, props.mode, props.network, props.fixed, props.pagedIndex)
  const editor = draft ? ledgerPathEditorModel(draft) : null
  const previousPage = props.page - 1
  const nextPage = props.page + 1
  const rows = boundRows(props.nearBound)
  const showBound = props.family === 'near' && props.selectedPath !== undefined

  useEffect(() => {
    setPageText(String(props.page))
  }, [props.page])

  useEffect(() => {
    setIndexText(String(props.pagedIndex))
    setIndexError(false)
  }, [props.pagedIndex, props.family, props.mode])

  useEffect(() => {
    setEditingPath(false)
    setPathError('')
    setPathText(editor?.text ?? '')
  }, [editor?.text])

  const commit = (result: {
    readonly ok: true
    readonly draft: LedgerPathDraft
    readonly page: LedgerPageNumber
    readonly reread: boolean
  }) => {
    props.onPathCommit({
      fixed: ledgerPathFixed(result.draft),
      page: result.page,
      paged: result.draft.paged,
      reread: result.reread
    })
  }

  const confirmPath = () => {
    if (!draft) return
    const result = confirmLedgerPathText(draft, props.page, pathText)
    if (!result.ok) {
      switch (result.code) {
        case 'empty':
          setPathError('hardware.emptyPath')
          break
        case 'non-canonical':
          setPathError('hardware.invalidAccountField')
          break
        case 'out-of-range':
          setPathError('hardware.accountIndexRange')
          break
        case 'disallowed-field':
          setPathError(
            'account' in draft
              ? 'hardware.onlyThirdAndIndex'
              : draft.templateId === 'evm-ledger-live'
                ? 'hardware.onlyAccountIndex'
                : 'hardware.onlyIndex'
          )
      }
      return
    }
    setPathError('')
    setEditingPath(false)
    commit(result)
  }

  const stepIndex = (direction: -1 | 1) => {
    if (!draft) return
    const next = props.pagedIndex + direction
    if (!isLedgerDerivationIndex(next)) return
    const result = stepLedgerPagedIndex(draft, props.page, parseLedgerDerivationIndex(String(next)))
    if (!result.ok) {
      setPathError('hardware.indexRange')
      return
    }
    setPathError('')
    commit(result)
  }

  const commitIndex = () => {
    if (!draft || props.busy) return
    const result = stepLedgerPagedIndex(draft, props.page, parseLedgerDerivationIndex(indexText))
    if (!result.ok) {
      setIndexError(true)
      return
    }
    if (result.draft.paged === props.pagedIndex && result.page === props.page) {
      setIndexError(false)
      return
    }
    setIndexError(false)
    commit(result)
  }

  return (
    <div className="page-content min-h-0 w-full max-w-[440px] space-y-2">
      <div className="flex items-center gap-2">
        <ChainIcon chain={props.family} showTooltip={false} className="size-6 rounded-full" />
        <h2 className="text-sm font-medium">{t('hardware.selectAccount')}</h2>
        <span className="ml-auto max-w-32 truncate text-xs text-muted">
          {props.family === 'zcash'
            ? props.network === 'mainnet'
              ? 'Zcash'
              : 'Zcash Testnet'
            : ledgerAccountPreviewNetworkName(props.previews)}
        </span>
      </div>
      {showMode && (
        <select
          aria-label={t('hardware.derivationMode')}
          value={props.mode}
          disabled={props.busy}
          className="h-8 w-full rounded-md border border-input bg-card px-3 text-xs"
          onChange={event => {
            const option = modes.find(mode => mode.value === event.target.value)
            if (option) props.onMode(option.value)
          }}
        >
          {modes.map(mode => (
            <option key={mode.value} value={mode.value}>
              {mode.value === 'ledger-live' || mode.value === 'noir'
                ? mode.label
                : t(`hardware.${mode.value}`)}
            </option>
          ))}
        </select>
      )}
      <div
        className="space-y-1.5"
        aria-busy={props.busy}
        role={props.busy ? 'status' : undefined}
        aria-label={props.busy ? props.busyMessage : undefined}
      >
        {props.busy
          ? Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="rounded-xl border border-border bg-card px-3 py-1">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-3 w-40" />
                  <Skeleton className="h-3 w-14" />
                </div>
                <Skeleton className="mt-0.5 h-3 w-28" />
              </div>
            ))
          : props.candidates.map(candidate => {
              const path =
                candidate.kind === 'zcash'
                  ? candidate.preview.derivationPath
                  : candidate.account.derivationPath
              const address =
                candidate.kind === 'zcash'
                  ? candidate.preview.displayAddress
                  : 'address' in candidate.account
                    ? candidate.account.address
                    : null
              if (address === null) return null
              const added =
                candidate.kind === 'public' &&
                candidate.account.family !== 'near' &&
                candidate.registered
              const selected = props.selectedPath === path
              const lockedOut = indexLocked && !selected
              return (
                <button
                  key={path}
                  type="button"
                  disabled={props.busy || added || lockedOut}
                  aria-pressed={selected}
                  className={cn(
                    'w-full rounded-xl border px-3 py-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50',
                    selected && indexLocked && 'disabled:opacity-100',
                    selected
                      ? 'border-primary bg-primary/5'
                      : cn('border-border bg-card', !lockedOut && 'hover:border-muted')
                  )}
                  onClick={() => props.onSelect(candidate)}
                >
                  <span className="flex items-center justify-between gap-2 text-xs">
                    <span className="min-w-0 truncate font-mono" title={path}>
                      {pathLabel(path)}
                    </span>
                    {candidate.kind === 'public' && (
                      <span className="shrink-0 text-muted">
                        {added ? t('hardware.added') : previewLabel(t, props.previews[path])}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block font-mono text-xs text-muted" title={address}>
                    {shortenAddress(address)}
                  </span>
                </button>
              )
            })}
      </div>
      {props.constraint.kind === 'index-locked' && (
        <LedgerConstraintNotice notice={props.constraint.notice} />
      )}
      {props.duplicateMessage !== '' && (
        <p className="text-xs text-danger">{props.duplicateMessage}</p>
      )}
      {props.mode !== 'root' && !indexLocked && (
        <div className="space-y-1">
          <div className="flex items-center gap-1 justify-between">
            <Button
              size="sm"
              variant="outline"
              className="h-8 px-2 text-xs"
              disabled={props.busy || !isLedgerPageNumber(previousPage)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                if (isLedgerPageNumber(previousPage)) props.onPage(previousPage)
              }}
            >
              {t('hardware.previousPage')}
            </Button>
            <div className="flex items-center gap-1 justify-center">
              <Input
                aria-label={t('hardware.page')}
                inputMode="numeric"
                autoComplete="off"
                className="h-8 w-20 px-2 text-xs"
                value={pageText}
                disabled={props.busy}
                aria-invalid={!parsedPage.ok}
                onChange={event => setPageText(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && parsedPage.ok) props.onPage(parsedPage.page)
                }}
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 px-2 text-xs"
                disabled={props.busy || !parsedPage.ok}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  if (parsedPage.ok) props.onPage(parsedPage.page)
                }}
              >
                {t('hardware.go')}
              </Button>
              <span className="shrink-0 text-xs text-muted">/ {LEDGER_PAGE_COUNT}</span>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 px-2 text-xs"
              disabled={props.busy || !isLedgerPageNumber(nextPage)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                if (isLedgerPageNumber(nextPage)) props.onPage(nextPage)
              }}
            >
              {t('hardware.nextPage')}
            </Button>
          </div>
          {!parsedPage.ok && (
            <p className="text-xs text-danger">
              {t('hardware.pageRange', { max: LEDGER_PAGE_COUNT })}
            </p>
          )}
        </div>
      )}
      {editor && draft && !indexLocked && (
        <div className="space-y-1">
          <div className="flex items-center gap-1">
            <Input
              aria-label={t('hardware.derivationPath')}
              autoComplete="off"
              className="h-8 min-w-0 flex-1 px-2 font-mono text-xs"
              value={editingPath ? pathText : editor.text}
              readOnly={!editingPath}
              disabled={props.busy}
              aria-invalid={pathError !== ''}
              onChange={event => setPathText(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && editingPath) confirmPath()
              }}
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8 w-8 shrink-0 px-0"
              disabled={props.busy}
              aria-label={editingPath ? t('hardware.confirmPath') : t('hardware.editPath')}
              onClick={() => {
                if (!editingPath) {
                  setPathText(editor.text)
                  setPathError('')
                  setEditingPath(true)
                  return
                }
                confirmPath()
              }}
            >
              <Icon icon={editingPath ? 'lucide:check' : 'lucide:pencil'} width={16} />
            </Button>
            <span className="shrink-0 text-xs text-muted">/</span>
            <div
              className={cn(
                'flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border bg-card',
                parsedIndex.ok ? 'border-input focus-within:border-ring' : 'border-destructive'
              )}
            >
              <Input
                aria-label={t('hardware.index')}
                inputMode="numeric"
                autoComplete="off"
                className="h-8 w-28 shrink-0 border-0 bg-transparent px-2 font-mono text-xs shadow-none focus-visible:ring-0 md:text-xs"
                value={indexText}
                disabled={props.busy}
                aria-invalid={!parsedIndex.ok}
                onChange={event => setIndexText(event.target.value)}
                onBlur={event => {
                  if (event.relatedTarget instanceof HTMLSelectElement) return
                  commitIndex()
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter') commitIndex()
                }}
              />
              <span className="flex w-6 flex-col border-l border-input">
                <button
                  type="button"
                  className="flex min-h-0 flex-1 items-center justify-center text-muted hover:text-foreground disabled:opacity-40"
                  aria-label={t('hardware.increaseIndex')}
                  disabled={props.busy || props.pagedIndex === LEDGER_PAGED_INDEX_LIMIT}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => stepIndex(1)}
                >
                  <Icon icon="lucide:chevron-up" width={12} />
                </button>
                <button
                  type="button"
                  className="flex min-h-0 flex-1 items-center justify-center border-t border-input text-muted hover:text-foreground disabled:opacity-40"
                  aria-label={t('hardware.decreaseIndex')}
                  disabled={props.busy || props.pagedIndex === 0}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => stepIndex(-1)}
                >
                  <Icon icon="lucide:chevron-down" width={12} />
                </button>
              </span>
            </div>
            {editor.suffix !== '' && (
              <span className="shrink-0 font-mono text-xs text-muted">{editor.suffix}</span>
            )}
          </div>
          {pathError !== '' && (
            <p className="text-xs text-danger">{t(pathError, { max: LEDGER_PAGED_INDEX_LIMIT })}</p>
          )}
          {indexError && (
            <p className="text-xs text-danger">
              {t('hardware.indexRange', { max: LEDGER_PAGED_INDEX_LIMIT })}
            </p>
          )}
        </div>
      )}
      {showBound && props.nearBound.status === 'open' && (
        <div className="space-y-1.5">
          {props.nearBound.load.status === 'pending' && (
            <div
              role="status"
              aria-label={t('hardware.loadingNear')}
              className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
            >
              <Skeleton className="size-4 shrink-0 rounded-sm" />
              <Skeleton className="h-3 min-w-0 flex-1" />
              <Skeleton className="h-3 w-16 shrink-0" />
            </div>
          )}
          {rows.map(row => {
            const checked =
              !row.imported && props.nearBound.status === 'open'
                ? props.nearBound.checkedAccountIds.has(row.accountId)
                : false
            return (
              <label
                key={row.accountId}
                className={cn(
                  'flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 cursor-pointer',
                  row.imported && 'opacity-50'
                )}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 cursor-pointer"
                  checked={checked}
                  disabled={props.busy || row.imported}
                  onChange={() => props.onToggleNearAccount(row.accountId)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-xs">
                    <span className="min-w-0 truncate font-mono" title={row.accountId}>
                      {shortenAddress(row.accountId)}
                    </span>
                    <span className="shrink-0 text-muted">
                      {row.imported ? t('hardware.added') : nearBoundBalance(row.balanceYocto)}
                    </span>
                  </span>
                </span>
              </label>
            )
          })}
          {props.nearBound.load.status === 'failed' && (
            <InlineError
              message={t('hardware.nearUnavailable')}
              retrying={props.busy}
              onRetry={props.onRetryNearBound}
            />
          )}
        </div>
      )}
      {Object.values(props.previews).some(preview => preview.status === 'unavailable') && (
        <InlineError
          message={t('hardware.balancesUnavailable')}
          retrying={props.busy}
          onRetry={props.onRetryPreview}
        />
      )}
      {props.error && (
        <InlineError
          message={props.error}
          retrying={props.busy}
          onRetry={() => props.onPage(props.page)}
        />
      )}
    </div>
  )
}
