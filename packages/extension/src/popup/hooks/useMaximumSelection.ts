import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import type { TransferMaximum } from '@/services/send/transfer-maximum'
import { formatBaseUnitDecimalAmount, parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import {
  useTransferMaximumEstimate,
  type MaximumEstimateOptions
} from './useTransferMaximumEstimate'
import {
  createMaximumSelection,
  resolveMaximumSelection,
  resolveSelectedSwapMaximum,
  resolveReserveDisplayAmount,
  type MaximumReserve,
  type MaximumSelection
} from '@/core/transactions/transfer-maximum'

export function useMaximumSelection<Result extends TransferMaximum = TransferMaximum>({
  scope,
  priceUsd,
  initialSelected = false,
  draft,
  reserve,
  estimate,
  amount,
  onAmountChange,
  followReserve = false
}: {
  readonly scope: string
  readonly priceUsd?: MaximumSelection['priceUsd']
  readonly initialSelected?: boolean
  readonly draft?: { readonly availableRaw: string | null; readonly initialAmount?: string }
  readonly reserve?: MaximumReserve
  readonly estimate?: MaximumEstimateOptions<Result> & { readonly decimals: number }
  readonly amount?: string
  readonly onAmountChange?: (amount: string) => void
  readonly followReserve?: boolean
}) {
  const availableRaw = reserve?.availableRaw ?? draft?.availableRaw ?? null
  const [selection, setSelection] = useState<MaximumSelection | null>(() => {
    if (!initialSelected) return null
    return createMaximumSelection(
      { scope, priceUsd },
      draft?.initialAmount === undefined ? undefined : { amount: draft.initialAmount, availableRaw }
    )
  })
  const { selection: current, reservePriceUsd } = resolveMaximumSelection(selection, {
    scope,
    priceUsd,
    availableRaw
  })
  if (current !== selection) setSelection(current)

  const estimation = useTransferMaximumEstimate(
    estimate && { ...estimate, autoRequest: current !== null && !reserve }
  )
  const selectableAmount = resolveReserveDisplayAmount(reserve, priceUsd)
  const maximumPending =
    current !== null && !reserve && !!estimate && (estimation.loading || estimation.value === null)
  let selectedAmount: string | null = null
  let selectedRaw: string | null = null
  if (current && reserve) {
    selectedAmount =
      current.draft?.amount ??
      (reservePriceUsd === priceUsd
        ? selectableAmount
        : resolveReserveDisplayAmount(reserve, reservePriceUsd))
    if (selectedAmount)
      selectedRaw = parsePositiveDisplayUnitAmount(selectedAmount, reserve.decimals)
  } else if (current && estimate && !maximumPending && estimation.value) {
    selectedRaw = estimation.value.amountRaw
    selectedAmount = formatBaseUnitDecimalAmount(selectedRaw, estimate.decimals)
  }
  const applyAmount = (value: string) => {
    if (
      amount === undefined ||
      !value ||
      resolveSelectedSwapMaximum({
        currentAmount: amount,
        maximumAmount: value
      }) !== null
    )
      onAmountChange?.(value)
  }
  const shouldSyncReserve = followReserve && current !== null && reserve !== undefined
  const syncReserve = useEffectEvent(applyAmount)
  useEffect(() => {
    if (shouldSyncReserve) syncReserve(selectedAmount ?? '')
  }, [shouldSyncReserve, selectedAmount])

  const selectMaximum = () => {
    if (reserve && selectableAmount === null) return
    setSelection(createMaximumSelection({ scope, priceUsd }))
    if (selectableAmount !== null) applyAmount(selectableAmount)
    else if (current && estimate?.enabled) void estimation.request()
  }
  const clearMaximum = useCallback(() => setSelection(null), [])
  const restoreMaximum = (amount: string, draftAvailableRaw = availableRaw) => {
    setSelection(
      createMaximumSelection({ scope, priceUsd }, { amount, availableRaw: draftAvailableRaw })
    )
  }

  return {
    maxSelected: current !== null,
    selectableAmount,
    selectedAmount,
    selectedRaw,
    maximumPending,
    estimation,
    selectMaximum,
    clearMaximum,
    restoreMaximum
  }
}
