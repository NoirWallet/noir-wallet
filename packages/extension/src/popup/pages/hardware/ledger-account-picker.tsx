import { Icon } from '@iconify/react'
import { useTranslation, type Translator } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { ChainIcon } from '../../components/common/ChainIcon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../../components/ui/dropdown-menu'
import { DerivationAddressRow } from '../../components/derivation/DerivationAddressRow'
import { DerivationIndexPager } from '../../components/derivation/DerivationIndexPager'
import {
  DerivationPathEditor,
  type DerivationEditResult
} from '../../components/derivation/DerivationPathEditor'
import { Skeleton } from '../../components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Network } from '@/types'
import { formatBaseUnitDecimalAmount, formatDecimalAmount } from '@/lib/number-format'
import type {
  LedgerDerivationMode,
  LedgerEvmDerivationMode
} from '@/core/wallet/ledger-derivation-path'
import {
  evmConfirmControl,
  evmFollowerLockedField,
  evmLedgerEditor,
  evmSelectionFromPager,
  type EvmLedgerPaging
} from '@/core/wallet/evm-ledger-selection'
import {
  ledgerFollowerNotice,
  type LedgerPickerConstraint
} from '@/core/wallet/ledger-aligned-account'
import {
  isLedgerDerivationIndex,
  LEDGER_PAGE_COUNT,
  LEDGER_PAGED_INDEX_LIMIT,
  ledgerPageForIndex,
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
  type LedgerPathFieldCode,
  type LedgerPathFixed,
  type LedgerPathTemplateId
} from '@/core/wallet/ledger-path-template'
import {
  LEDGER_PATH_MODES,
  type LedgerAccountCandidate,
  type LedgerSelectableFamily
} from '@/services/hardware/ledger-account-discovery-model'
import {
  ledgerAccountPreviewLabel,
  ledgerAccountPreviewNetworkName,
  listLedgerEvmPreviewChains,
  type LedgerAccountPreview
} from '@/services/hardware/ledger-account-preview'
import {
  type LedgerNearBoundRow,
  type LedgerNearBoundState
} from '@/services/hardware/ledger-near-bound-accounts'

export interface LedgerPathCommit {
  readonly fixed?: LedgerPathFixed
  readonly page: LedgerPageNumber
  readonly paged: LedgerDerivationIndex
  readonly held?: LedgerDerivationIndex
  readonly paging?: EvmLedgerPaging
  readonly reread: boolean
}

function isEvmMode(mode: LedgerDerivationMode): mode is LedgerEvmDerivationMode {
  return mode === 'ledger-live' || mode === 'standard' || mode === 'legacy'
}

function templateIdFor(
  family: LedgerSelectableFamily,
  mode: LedgerDerivationMode,
  network: Network
): LedgerPathTemplateId | null {
  if (family === 'near' && mode === 'standard') return 'near'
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
    if (fixed.templateId === 'near') {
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

function pickerNotice(
  constraint: LedgerPickerConstraint,
  family: LedgerSelectableFamily,
  currentPath: string | undefined
): string | null {
  if (
    constraint.kind !== 'index-locked' &&
    constraint.kind !== 'evm-field-locked' &&
    constraint.kind !== 'near-field-locked'
  ) {
    return null
  }
  const derivationPath =
    constraint.kind === 'index-locked' ? constraint.derivationPath : currentPath
  if (!derivationPath) return null
  return ledgerFollowerNotice({
    sourceOrigin: constraint.sourceOrigin,
    sourceFamily: constraint.sourceFamily,
    sourcePath: constraint.sourcePath,
    followerFamily: family,
    derivationPath,
    otherPaths: constraint.otherPaths
  })
}

function LedgerConstraintNotice(props: { readonly notice: string }) {
  const parts = props.notice.split(/(m\/[0-9']+(?:\/[0-9']+)*)/g)
  return (
    <p className="whitespace-pre-line text-xs leading-5 text-foreground">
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
  readonly evmHeld: LedgerDerivationIndex
  readonly evmPaging: EvmLedgerPaging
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
  readonly evmChainId: string
  readonly onEvmChain: (chainId: string) => void
  readonly onRetryPreview: () => void
  readonly onToggleNearAccount: (accountId: string) => void
  readonly onRetryNearBound: () => void
}) {
  const { t } = useTranslation()
  const modes = LEDGER_PATH_MODES[props.family]
  const pageLocked = props.constraint.kind === 'index-locked'
  const nearLocked = props.constraint.kind === 'near-field-locked'
  const showMode =
    (props.constraint.kind === 'free' || props.constraint.kind === 'evm-field-locked') &&
    modes.length > 1
  const evmMode = props.family === 'evm' && isEvmMode(props.mode) ? props.mode : null
  const evmSelection = evmMode
    ? evmSelectionFromPager({
        mode: evmMode,
        paged: props.pagedIndex,
        held: props.evmHeld,
        paging: props.evmPaging
      })
    : null
  const evmEditor = evmSelection ? evmLedgerEditor(evmSelection) : null
  const lockedField =
    props.constraint.kind === 'evm-field-locked' && evmMode ? evmFollowerLockedField(evmMode) : null
  const draft = evmSelection
    ? null
    : draftFor(props.family, props.mode, props.network, props.fixed, props.pagedIndex)
  const editor = draft ? ledgerPathEditorModel(draft) : null
  const notice = pickerNotice(
    props.constraint,
    props.family,
    evmEditor?.fullPath ?? editor?.fullPath
  )
  const pathEditorText = evmEditor?.text ?? editor?.text ?? ''
  const pathSuffix = evmEditor ? '' : (editor?.suffix ?? '')
  // The stepper is always the address index. Ledger Live pages the account in the text.
  const stepperIndex = evmEditor ? evmEditor.addressIndex : props.pagedIndex
  const rows = boundRows(props.nearBound)
  const showBound = props.family === 'near' && props.selectedPath !== undefined
  const accepted = (): DerivationEditResult => ({ ok: true })
  const rejected = (message: string): DerivationEditResult => ({ ok: false, message })
  const rejectPrefix = (code: LedgerPathFieldCode): DerivationEditResult => {
    switch (code) {
      case 'empty':
        return rejected(t('hardware.emptyPath'))
      case 'non-canonical':
        return rejected(t('hardware.invalidAccountField'))
      case 'out-of-range':
        return rejected(t('hardware.accountIndexRange', { max: LEDGER_PAGED_INDEX_LIMIT }))
      case 'disallowed-field':
        return rejected(
          t(
            nearLocked || lockedField === 'address-index'
              ? 'hardware.onlyAccountIndex'
              : props.family === 'zcash'
                ? 'hardware.onlyIndex'
                : 'hardware.onlyThirdAndIndex'
          )
        )
    }
  }
  const rejectIndex = () => rejected(t('account.invalidIndex', { max: LEDGER_PAGED_INDEX_LIMIT }))
  const evmPreviewChains = props.family === 'evm' ? listLedgerEvmPreviewChains(props.network) : []
  const selectedEvmPreviewChain =
    evmPreviewChains.find(chain => chain.chainId === props.evmChainId) ?? evmPreviewChains[0]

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

  const commitEvm = (result: {
    readonly page: LedgerPageNumber
    readonly paged: LedgerDerivationIndex
    readonly held: LedgerDerivationIndex
    readonly reread: boolean
  }) => {
    props.onPathCommit({
      page: result.page,
      paged: result.paged,
      held: result.held,
      paging: props.evmPaging,
      reread: result.reread
    })
  }

  const confirmPrefix = (prefixDraft: string, indexDraft: string): DerivationEditResult => {
    if (lockedField === 'account') return rejected(t('hardware.onlyIndex'))
    if (evmSelection) {
      const result = evmConfirmControl({
        selection: evmSelection,
        paging: props.evmPaging,
        confirmed: 'account',
        accountText: prefixDraft,
        indexText: indexDraft
      })
      if (!result.ok) return rejectPrefix(result.code)
      commitEvm(result)
      return accepted()
    }
    if (!draft) return accepted()
    const result = confirmLedgerPathText(draft, props.page, prefixDraft)
    if (!result.ok) return rejectPrefix(result.code)
    if (nearLocked && result.draft.templateId === 'near') {
      const page = ledgerPageForIndex(result.draft.account)
      props.onPathCommit({
        fixed: ledgerPathFixed(result.draft),
        page,
        paged: props.pagedIndex,
        reread: result.reread || page !== props.page
      })
      return accepted()
    }
    commit(result)
    return accepted()
  }

  const stepIndex = (
    direction: -1 | 1,
    indexText: string,
    prefixDraft: string
  ): DerivationEditResult => {
    if (lockedField === 'address-index') return accepted()
    const current = Number(indexText)
    const next = current + direction
    if (!isLedgerDerivationIndex(current) || !isLedgerDerivationIndex(next)) return accepted()
    if (evmSelection) {
      const result = evmConfirmControl({
        selection: evmSelection,
        paging: props.evmPaging,
        confirmed: 'address-index',
        accountText: prefixDraft,
        indexText: String(next)
      })
      if (!result.ok) return rejectIndex()
      commitEvm(result)
      return accepted()
    }
    if (!draft) return accepted()
    const result = stepLedgerPagedIndex(draft, props.page, parseLedgerDerivationIndex(String(next)))
    if (!result.ok) return rejectIndex()
    commit(result)
    return accepted()
  }

  const commitIndex = (indexDraft: string, prefixDraft: string): DerivationEditResult => {
    if (props.busy || lockedField === 'address-index') return accepted()
    if (evmSelection) {
      const result = evmConfirmControl({
        selection: evmSelection,
        paging: props.evmPaging,
        confirmed: 'address-index',
        accountText: prefixDraft,
        indexText: indexDraft
      })
      if (!result.ok) return rejectIndex()
      if (result.reread) commitEvm(result)
      return accepted()
    }
    if (!draft) return accepted()
    const result = stepLedgerPagedIndex(draft, props.page, parseLedgerDerivationIndex(indexDraft))
    if (!result.ok) return rejectIndex()
    if (result.draft.paged !== props.pagedIndex || result.page !== props.page) commit(result)
    return accepted()
  }

  return (
    <div className="page-content min-h-0 w-full max-w-[440px] space-y-2">
      <div className="flex items-center gap-2">
        <ChainIcon chain={props.family} showTooltip={false} className="size-6 rounded-full" />
        <h2 className="text-sm font-medium">{t('hardware.selectAccount')}</h2>
        {props.family === 'evm' && selectedEvmPreviewChain ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('hardware.evmNetworks')}
                disabled={props.busy}
                className="wallet-interactive group ml-auto inline-flex h-6 min-w-0 max-w-40 items-center gap-1 rounded-md px-1 text-xs text-muted focus-visible:outline-2 focus-visible:outline-primary enabled:hover:bg-accent disabled:opacity-50"
              >
                <ChainIcon
                  chain={selectedEvmPreviewChain.iconChain}
                  showTooltip={false}
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 truncate">{selectedEvmPreviewChain.displayName}</span>
                <Icon
                  icon="lucide:chevron-down"
                  className="size-3.5 shrink-0 group-data-[state=open]:rotate-180"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={props.evmChainId} onValueChange={props.onEvmChain}>
                {evmPreviewChains.map(chain => (
                  <DropdownMenuRadioItem key={chain.chainId} value={chain.chainId}>
                    <ChainIcon
                      chain={chain.iconChain}
                      showTooltip={false}
                      className="size-4 shrink-0"
                    />
                    {chain.displayName}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="ml-auto max-w-32 truncate text-xs text-muted">
            {props.family === 'zcash'
              ? props.network === 'mainnet'
                ? 'Zcash'
                : 'Zcash Testnet'
              : ledgerAccountPreviewNetworkName(props.previews)}
          </span>
        )}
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
              {mode.value === 'ledger-live' ? mode.label : t(`hardware.${mode.value}`)}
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
              const lockedOut = pageLocked && !selected
              return (
                <DerivationAddressRow
                  key={path}
                  pathText={pathLabel(path)}
                  address={address}
                  trailingText={
                    candidate.kind === 'public'
                      ? added
                        ? t('hardware.added')
                        : previewLabel(t, props.previews[path])
                      : undefined
                  }
                  selected={selected}
                  disabled={props.busy || added || lockedOut}
                  onSelect={() => props.onSelect(candidate)}
                />
              )
            })}
      </div>
      {notice && <LedgerConstraintNotice notice={notice} />}
      {props.duplicateMessage !== '' && (
        <p className="text-xs text-warning">{props.duplicateMessage}</p>
      )}
      {props.error !== '' && <p className="text-xs text-warning">{props.error}</p>}
      {props.mode !== 'root' && !pageLocked && (
        <DerivationIndexPager
          page={props.page}
          pageCount={LEDGER_PAGE_COUNT}
          disabled={props.busy}
          parsePage={text => {
            const parsed = parseLedgerPageNumber(text)
            return parsed.ok
              ? parsed
              : { ok: false, message: t('hardware.pageRange', { max: LEDGER_PAGE_COUNT }) }
          }}
          onPage={page => {
            const parsed = parseLedgerPageNumber(String(page))
            if (parsed.ok) props.onPage(parsed.page)
          }}
        />
      )}
      {(evmEditor || (editor && draft)) && !pageLocked && (
        <DerivationPathEditor
          key={`${props.family}-${props.mode}`}
          prefix={pathEditorText}
          suffix={pathSuffix}
          indexText={String(stepperIndex)}
          prefixLocked={lockedField === 'account'}
          indexLocked={lockedField === 'address-index' || nearLocked}
          stepMin={0}
          stepMax={LEDGER_PAGED_INDEX_LIMIT}
          disabled={props.busy}
          confirmPrefix={confirmPrefix}
          commitIndex={commitIndex}
          stepIndex={stepIndex}
        />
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
                  'flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2',
                  row.imported || props.busy ? 'cursor-not-allowed' : 'cursor-pointer',
                  row.imported && 'opacity-25'
                )}
              >
                <input
                  type="checkbox"
                  className={cn(
                    'size-4 shrink-0',
                    props.busy || row.imported ? 'cursor-not-allowed' : 'cursor-pointer'
                  )}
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
              tone="warning"
            />
          )}
        </div>
      )}
      {Object.values(props.previews).some(preview => preview.status === 'unavailable') && (
        <InlineError
          message={t('hardware.balancesUnavailable')}
          retrying={props.busy}
          onRetry={props.onRetryPreview}
          tone="warning"
        />
      )}
    </div>
  )
}
