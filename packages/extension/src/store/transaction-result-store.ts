import { create } from 'zustand'
import {
  canTransitionTransactionStep,
  type TransactionStep
} from '@/core/transactions/transaction-step'
import { mergeSwapProgressStatus, type SwapStatus } from '@/core/swap/swap-progress'
import type {
  ConfidentialFundingPhase,
  ConfidentialFundingProgress
} from '@/core/transactions/confidential-funding-progress'
import type {
  TransactionResultData,
  ZcashSendRetry,
  ZcashTransactionResult
} from '@/core/transactions/transaction-result'

interface TransactionResultStore {
  data: TransactionResultData | null
  returnPath: string
  retry: ZcashSendRetry | null
  setResult: (data: TransactionResultData, returnPath?: string, retry?: ZcashSendRetry) => void
  updateStep: (
    step: TransactionStep,
    updates?: Partial<ZcashTransactionResult>,
    accountKey?: string,
    transactionId?: string
  ) => void
  updateSwapStatus: (status: SwapStatus) => void
  updateConfidentialFunding: (input: {
    phase: ConfidentialFundingPhase
    completed: number
    total: number
    stage: ConfidentialFundingProgress['stage']
    message: string
    status: SwapStatus
  }) => void
  clear: () => void
}

export const useTransactionResultStore = create<TransactionResultStore>()((set, get) => ({
  data: null,
  returnPath: '/',
  retry: null,

  setResult: (data, returnPath = '/', retry) => {
    set({ data, returnPath, retry: retry ?? null })
  },

  updateStep: (step, updates, accountKey, transactionId) => {
    const current = get().data
    if (!current || current.type !== 'zcash') return
    if (accountKey && current.accountKey !== accountKey) return
    if (transactionId && current.transactionId !== transactionId) return
    if (!canTransitionTransactionStep(current.step, step)) return
    set({
      data: { ...current, step, ...updates }
    })
  },

  updateSwapStatus: status => {
    const current = get().data
    if (!current || current.type !== 'swap') return
    const merged = mergeSwapProgressStatus(current.status, status)
    if (merged !== current.status) set({ data: { ...current, status: merged } })
  },

  updateConfidentialFunding: input => {
    const current = get().data
    if (!current || current.type !== 'swap' || !current.confidentialFunding) return
    set({
      data: {
        ...current,
        status: input.status,
        confidentialFunding: {
          ...current.confidentialFunding,
          phase: input.phase,
          completed: input.completed,
          total: input.total,
          stage: input.stage,
          message: input.message
        }
      }
    })
  },

  clear: () => {
    set({ data: null, returnPath: '/', retry: null })
  }
}))
