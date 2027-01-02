import { useRef, useState } from 'react'
import { Icon } from '@iconify/react'

import { parseSelectedNetworkFamilies } from '@/core/wallet/account-network-selection'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import {
  getAccountNameValidationError,
  MAX_ACCOUNT_NAME_CODE_POINTS,
  normalizeAccountName
} from '@/core/wallet/account-name'
import { MAX_SELECTABLE_ACCOUNT_INDEX } from '@/core/wallet/account-index'
import {
  parseSoftwareAccountIndex,
  softwareAccountPath,
  isSoftwareAccountPathFamily,
  type SoftwareAccountPathNetwork
} from '@/core/wallet/software-account-path'
import { availableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { useTranslation } from '@/i18n'
import { openModal } from '@/popup/provider/ModalManager'
import { cn } from '@/lib/utils'

import { AccountNetworkFamilyChoices } from './AccountNetworkFamilyChoices'
import { DialogHeader, DialogTitle } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

const SHEET_CLASS =
  'flex max-h-[calc(100%-16px)] flex-col gap-6 rounded-t-[20px] border-0 bg-popover px-4 pb-10 pt-5 [&>[data-slot=dialog-close]]:right-3 [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]>svg]:size-6'

export type SoftwareAccountFormSelection = {
  readonly accountName: string
  readonly derivationIndex: number
  readonly selectedNetworkFamilies: readonly AccountNetworkFamily[]
}

function defaultAccountName(index: number): string {
  return `Account ${index + 1}`
}

export function openSoftwareAccountForm(input: {
  readonly network: SoftwareAccountPathNetwork
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly defaultSelectedFamilies: readonly AccountNetworkFamily[]
}): Promise<SoftwareAccountFormSelection | undefined> {
  return openModal({
    position: 'bottom',
    className: SHEET_CLASS,
    body: resolve => (
      <AddSoftwareAccountForm
        network={input.network}
        derivationIndex={input.derivationIndex}
        occupiedIndexes={input.occupiedIndexes}
        defaultSelectedFamilies={input.defaultSelectedFamilies}
        onContinue={resolve}
      />
    )
  })
}

function AddSoftwareAccountForm(props: {
  readonly network: SoftwareAccountPathNetwork
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly defaultSelectedFamilies: readonly AccountNetworkFamily[]
  readonly onContinue: (selection: SoftwareAccountFormSelection) => void
}) {
  const { t } = useTranslation()
  const nameEdited = useRef(false)
  const [index, setIndex] = useState(props.derivationIndex)
  const [name, setName] = useState(defaultAccountName(props.derivationIndex))
  const [selectedFamilies, setSelectedFamilies] = useState(props.defaultSelectedFamilies)
  const availableFamilies = availableSoftwareAccountFamilies()
  const pathPreviews: Partial<Record<AccountNetworkFamily, string>> = {}
  for (const family of availableFamilies) {
    if (!isSoftwareAccountPathFamily(family)) continue
    pathPreviews[family] = softwareAccountPath(family, props.network, index)
  }
  const nameError = getAccountNameValidationError(name)
  const continueDisabled = nameError !== null || selectedFamilies.length === 0

  const applyIndex = (next: number) => {
    setIndex(next)
    if (!nameEdited.current) setName(defaultAccountName(next))
  }

  const editPathIndex = async () => {
    const picked = await openModal<number | undefined>({
      position: 'bottom',
      className: SHEET_CLASS,
      onOpenAutoFocus: event => event.preventDefault(),
      body: resolve => (
        <AccountPathIndexSheet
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
          {nameError !== null && (
            <span className="block text-xs text-danger">
              {t('onboarding.accountNameInvalid', { max: MAX_ACCOUNT_NAME_CODE_POINTS })}
            </span>
          )}
        </label>
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1">
            <span className="text-sm text-muted">Networks</span>
            <button
              type="button"
              className="shrink-0 text-sm font-medium text-primary"
              onClick={() => void editPathIndex()}
            >
              Edit path index
            </button>
          </div>
          <AccountNetworkFamilyChoices
            availableFamilies={availableFamilies}
            selectedFamilies={selectedFamilies}
            onChange={setSelectedFamilies}
            pathPreviews={pathPreviews}
            variant="drawer"
          />
        </div>
      </div>
      {selectedFamilies.includes('zcash') && (
        <p className="-mb-4 text-xs text-muted">{t('onboarding.zcashBirthdayLookupPrivacy')}</p>
      )}
      <Button
        type="button"
        size="wallet"
        className="w-full text-background"
        disabled={continueDisabled}
        onClick={() => {
          if (continueDisabled) return
          props.onContinue({
            accountName: normalizeAccountName(name),
            derivationIndex: index,
            selectedNetworkFamilies: parseSelectedNetworkFamilies(selectedFamilies)
          })
        }}
      >
        Continue
      </Button>
    </>
  )
}

function AccountPathIndexSheet(props: {
  readonly derivationIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly onConfirm: (index: number) => void
}) {
  const { t } = useTranslation()
  const occupied = useRef(new Set(props.occupiedIndexes)).current
  const [indexDraft, setIndexDraft] = useState(String(props.derivationIndex))
  const parsed = parseSoftwareAccountIndex(indexDraft)
  const indexError = parsed.ok
    ? ''
    : t('account.invalidIndex', { max: MAX_SELECTABLE_ACCOUNT_INDEX })
  const indexTaken = parsed.ok && occupied.has(parsed.index)
  const atMin = parsed.ok && parsed.index === 0
  const atMax = parsed.ok && parsed.index === MAX_SELECTABLE_ACCOUNT_INDEX
  const confirmDisabled = !parsed.ok || indexTaken

  const stepIndex = (direction: -1 | 1) => {
    const current = parseSoftwareAccountIndex(indexDraft)
    if (!current.ok) return
    const next = parseSoftwareAccountIndex(String(current.index + direction))
    if (!next.ok) return
    setIndexDraft(String(next.index))
  }

  return (
    <>
      <DialogHeader className="relative flex min-h-6 shrink-0 flex-row items-center justify-start pr-8 text-left">
        <DialogTitle className="text-left text-base font-medium leading-6">
          Account path index
        </DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        <div
          className={cn(
            'flex h-8 w-full items-stretch overflow-hidden rounded-md border bg-card',
            parsed.ok ? 'border-input focus-within:border-ring' : 'border-destructive'
          )}
        >
          <Input
            aria-label="Index"
            inputMode="numeric"
            autoComplete="off"
            className="h-8 min-w-0 flex-1 border-0 bg-transparent px-2 font-mono text-xs shadow-none focus-visible:ring-0 md:text-xs"
            value={indexDraft}
            aria-invalid={!parsed.ok}
            onChange={event => setIndexDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || confirmDisabled) return
              const next = parseSoftwareAccountIndex(indexDraft)
              if (!next.ok || occupied.has(next.index)) return
              props.onConfirm(next.index)
            }}
          />
          <span className="flex w-6 flex-col border-l border-input">
            <button
              type="button"
              className="flex min-h-0 flex-1 items-center justify-center text-muted enabled:hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Increase index"
              disabled={!parsed.ok || atMax}
              onMouseDown={event => event.preventDefault()}
              onClick={() => stepIndex(1)}
            >
              <Icon icon="lucide:chevron-up" width={12} />
            </button>
            <button
              type="button"
              className="flex min-h-0 flex-1 items-center justify-center border-t border-input text-muted enabled:hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Decrease index"
              disabled={!parsed.ok || atMin}
              onMouseDown={event => event.preventDefault()}
              onClick={() => stepIndex(-1)}
            >
              <Icon icon="lucide:chevron-down" width={12} />
            </button>
          </span>
        </div>
        {indexError !== '' && <p className="text-xs text-danger">{indexError}</p>}
        {indexTaken && <p className="text-xs text-danger">{t('account.indexTaken')}</p>}
      </div>
      <Button
        type="button"
        size="wallet"
        className="w-full text-background"
        disabled={confirmDisabled}
        onClick={() => {
          const next = parseSoftwareAccountIndex(indexDraft)
          if (!next.ok || occupied.has(next.index)) return
          props.onConfirm(next.index)
        }}
      >
        Confirm
      </Button>
    </>
  )
}
