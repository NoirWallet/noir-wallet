import { useEffect, useRef, useState } from 'react'

import { useTranslation } from '@/i18n'
import { accountNetworkFamiliesWithoutSelection } from '@/core/wallet/account-network-selection'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { getAccountNameValidationError, normalizeAccountName } from '@/core/wallet/account-name'
import {
  MAX_SELECTABLE_ACCOUNT_INDEX,
  softwareAccountPageForIndex,
  softwareAccountPageIndexes
} from '@/core/wallet/account-index'
import {
  parseSoftwareAccountIndex,
  SOFTWARE_ACCOUNT_INDEX_ERROR,
  SOFTWARE_ACCOUNT_PATH_LOCKED_MESSAGE,
  softwareAccountPath,
  softwareAccountPathEditor,
  isSoftwareAccountPathFamily,
  type SoftwareAccountPathFamily,
  type SoftwareAccountPathNetwork
} from '@/core/wallet/software-account-path'
import { LEDGER_PAGE_COUNT, parseLedgerPageNumber } from '@/core/wallet/ledger-account-page'
import { availableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { openModal } from '@/popup/provider/ModalManager'

import { ChainIcon } from '../common/ChainIcon'
import { InlineError } from '../common/InlineError'
import { DerivationAddressRow } from '../derivation/DerivationAddressRow'
import { DerivationIndexPager } from '../derivation/DerivationIndexPager'
import { DerivationPathEditor, type DerivationEditResult } from '../derivation/DerivationPathEditor'
import { DialogHeader, DialogTitle } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Skeleton } from '../ui/skeleton'

const SHEET_CLASS =
  'flex max-h-[calc(100%-16px)] flex-col gap-6 rounded-t-[20px] border-0 bg-popover px-4 pb-10 pt-5 [&>[data-slot=dialog-close]]:right-3 [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]>svg]:size-6'

const ADDED_INDEX_MESSAGE = 'This account is already added.'

export type SoftwareAccountFormSelection = {
  readonly accountName: string
  readonly derivationIndex: number
}

function familiesForAddAccount(nearFlow: boolean): readonly SoftwareAccountPathFamily[] {
  const enabled = new Set<AccountNetworkFamily>(accountNetworkFamiliesWithoutSelection())
  return availableSoftwareAccountFamilies().filter(
    (family): family is SoftwareAccountPathFamily =>
      isSoftwareAccountPathFamily(family) && (family === 'near' ? nearFlow : enabled.has(family))
  )
}

function familyLabel(family: SoftwareAccountPathFamily, evmLabel: string): string {
  if (family === 'evm') return evmLabel
  if (family === 'bitcoin') return 'Bitcoin'
  if (family === 'solana') return 'Solana'
  if (family === 'near') return 'NEAR'
  return 'Zcash'
}

function FamilyIcon({ family }: { readonly family: SoftwareAccountPathFamily }) {
  if (family === 'evm') {
    return (
      <span aria-hidden="true" className="grid size-8 shrink-0 grid-cols-2 gap-[2px]">
        {(['eth', 'arb', 'avax', 'bsc'] as const).map(chain => (
          <ChainIcon key={chain} chain={chain} showTooltip={false} className="size-[15px]" />
        ))}
      </span>
    )
  }
  return <ChainIcon chain={family} showTooltip={false} className="size-8 shrink-0 rounded-md" />
}

function defaultAccountName(index: number): string {
  return `Account ${index + 1}`
}

export function openSoftwareAccountForm(input: {
  readonly walletId: string
  readonly network: SoftwareAccountPathNetwork
  readonly nearFlow: boolean
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
}): Promise<SoftwareAccountFormSelection | undefined> {
  return openModal({
    position: 'bottom',
    className: SHEET_CLASS,
    body: resolve => (
      <AddSoftwareAccountForm
        walletId={input.walletId}
        network={input.network}
        nearFlow={input.nearFlow}
        derivationIndex={input.derivationIndex}
        occupiedIndexes={input.occupiedIndexes}
        onContinue={resolve}
      />
    )
  })
}

function AddSoftwareAccountForm(props: {
  readonly walletId: string
  readonly network: SoftwareAccountPathNetwork
  readonly nearFlow: boolean
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly onContinue: (selection: SoftwareAccountFormSelection) => void
}) {
  const { t } = useTranslation()
  const nameEdited = useRef(false)
  const [index, setIndex] = useState(props.derivationIndex)
  const [name, setName] = useState(defaultAccountName(props.derivationIndex))
  const families = familiesForAddAccount(props.nearFlow)
  const nameError = getAccountNameValidationError(name)
  const evmLabel = t('onboarding.evmNetworks')

  const applyIndex = (next: number) => {
    setIndex(next)
    if (!nameEdited.current) setName(defaultAccountName(next))
  }

  const editPath = async (family: SoftwareAccountPathFamily) => {
    const picked = await openModal<number | undefined>({
      position: 'bottom',
      className: SHEET_CLASS,
      onOpenAutoFocus: event => event.preventDefault(),
      body: resolve => (
        <SoftwareAccountPathSheet
          walletId={props.walletId}
          family={family}
          network={props.network}
          derivationIndex={index}
          occupiedIndexes={props.occupiedIndexes}
          onConfirm={resolve}
        />
      )
    })
    if (picked !== undefined) applyIndex(picked)
  }

  return (
    <>
      <DialogHeader className="relative flex min-h-6 shrink-0 flex-row items-center justify-start pr-8 text-left">
        <DialogTitle className="text-left text-base font-medium leading-6">Add account</DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        <label className="block space-y-2">
          <span className="text-sm text-muted">Account name</span>
          <Input
            aria-label="Account name"
            value={name}
            autoComplete="off"
            aria-invalid={nameError !== null}
            onChange={event => {
              nameEdited.current = true
              setName(event.target.value)
            }}
          />
          {nameError !== null && <span className="block text-xs text-danger">{nameError}</span>}
        </label>
        <div className="space-y-1">
          {families.map(family => {
            const label = familyLabel(family, evmLabel)
            const path = softwareAccountPath(family, props.network, index)
            return (
              <div key={family} className="flex min-h-14 items-center gap-3 rounded-md px-1">
                <FamilyIcon family={family} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="mt-0.5 block truncate font-mono text-xs text-muted" title={path}>
                    {path}
                  </span>
                </span>
                <button
                  type="button"
                  className="shrink-0 text-sm font-medium text-primary"
                  onClick={() => void editPath(family)}
                >
                  Edit path
                </button>
              </div>
            )
          })}
        </div>
      </div>
      <Button
        type="button"
        size="wallet"
        className="w-full text-background"
        disabled={nameError !== null}
        onClick={() => {
          if (nameError !== null) return
          props.onContinue({
            accountName: normalizeAccountName(name),
            derivationIndex: index
          })
        }}
      >
        Continue
      </Button>
    </>
  )
}

function SoftwareAccountPathSheet(props: {
  readonly walletId: string
  readonly family: SoftwareAccountPathFamily
  readonly network: SoftwareAccountPathNetwork
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly onConfirm: (index: number) => void
}) {
  const { t } = useTranslation()
  const occupied = useRef(new Set(props.occupiedIndexes)).current
  const [index, setIndex] = useState(props.derivationIndex)
  const [page, setPage] = useState(() => softwareAccountPageForIndex(props.derivationIndex))
  const [addresses, setAddresses] = useState<ReadonlyMap<number, string> | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const indexes = softwareAccountPageIndexes(page)
  const editor = softwareAccountPathEditor(props.family, props.network, index)
  const label = familyLabel(props.family, t('onboarding.evmNetworks'))
  const indexTaken = occupied.has(index)

  useEffect(() => {
    let cancelled = false
    const requested = softwareAccountPageIndexes(page)
    setAddresses(null)
    setPreviewError('')
    void zcashWalletRuntimeClient
      .previewSoftwareAccountAddresses(props.walletId, props.family, requested)
      .then(rows => {
        if (cancelled) return
        setAddresses(new Map(rows.map(row => [row.index, row.address])))
      })
      .catch(error => {
        if (cancelled) return
        setPreviewError(
          error instanceof Error ? error.message : 'Unable to preview account addresses'
        )
      })
    return () => {
      cancelled = true
    }
  }, [props.walletId, props.family, page, attempt])

  const applyIndex = (next: number) => {
    setIndex(next)
    setPage(softwareAccountPageForIndex(next))
  }

  const commitIndex = (indexDraft: string): DerivationEditResult => {
    const parsed = parseSoftwareAccountIndex(indexDraft)
    if (!parsed.ok) return { ok: false, message: parsed.message }
    applyIndex(parsed.index)
    return { ok: true }
  }

  const stepIndex = (direction: -1 | 1, indexText: string): DerivationEditResult => {
    const parsed = parseSoftwareAccountIndex(indexText)
    if (!parsed.ok) return { ok: false, message: SOFTWARE_ACCOUNT_INDEX_ERROR }
    const next = parsed.index + direction
    const stepped = parseSoftwareAccountIndex(String(next))
    if (!stepped.ok) return { ok: true }
    applyIndex(stepped.index)
    return { ok: true }
  }

  return (
    <>
      <DialogHeader className="relative flex min-h-6 shrink-0 flex-row items-center justify-start pr-8 text-left">
        <DialogTitle className="text-left text-base font-medium leading-6">
          {label} path
        </DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        <div className="space-y-1.5">
          {previewError !== '' ? (
            <InlineError message={previewError} onRetry={() => setAttempt(value => value + 1)} />
          ) : addresses === null ? (
            indexes.map(rowIndex => <Skeleton key={rowIndex} className="h-12 w-full rounded-xl" />)
          ) : (
            indexes.map(rowIndex => {
              const address = addresses.get(rowIndex)
              if (!address) return <Skeleton key={rowIndex} className="h-12 w-full rounded-xl" />
              const taken = occupied.has(rowIndex)
              return (
                <DerivationAddressRow
                  key={rowIndex}
                  pathText={softwareAccountPath(props.family, props.network, rowIndex).slice(2)}
                  address={address}
                  trailingText={taken ? 'Added' : undefined}
                  selected={rowIndex === index}
                  disabled={taken}
                  onSelect={() => applyIndex(rowIndex)}
                />
              )
            })
          )}
        </div>
        <DerivationIndexPager
          page={page}
          pageCount={LEDGER_PAGE_COUNT}
          disabled={false}
          parsePage={text => {
            const parsed = parseLedgerPageNumber(text)
            return parsed.ok
              ? { ok: true, page: parsed.page }
              : { ok: false, message: parsed.message }
          }}
          onPage={nextPage => {
            const first = softwareAccountPageIndexes(nextPage)[0]
            if (first === undefined) return
            setPage(nextPage)
            setIndex(first)
          }}
        />
        <DerivationPathEditor
          prefix={editor.prefix}
          suffix={editor.suffix}
          indexText={editor.indexText}
          prefixLocked
          indexLocked={false}
          stepMin={0}
          stepMax={MAX_SELECTABLE_ACCOUNT_INDEX}
          disabled={false}
          confirmPrefix={() => ({ ok: false, message: SOFTWARE_ACCOUNT_PATH_LOCKED_MESSAGE })}
          commitIndex={indexDraft => commitIndex(indexDraft)}
          stepIndex={(direction, indexText) => stepIndex(direction, indexText)}
        />
        {indexTaken && <p className="text-xs text-danger">{ADDED_INDEX_MESSAGE}</p>}
      </div>
      <Button
        type="button"
        size="wallet"
        className="w-full text-background"
        disabled={indexTaken}
        onClick={() => {
          if (occupied.has(index)) return
          props.onConfirm(index)
        }}
      >
        Confirm
      </Button>
    </>
  )
}
