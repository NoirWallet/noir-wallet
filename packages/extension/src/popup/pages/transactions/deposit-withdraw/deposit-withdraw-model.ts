import type { DepositWithdrawCatalog } from './hooks/use-deposit-withdraw-catalog'
import type { DepositWithdrawQuote } from './hooks/use-deposit-withdraw-quote'
import type { DepositWithdrawSelection } from './hooks/use-deposit-withdraw-selection'
import type { DepositWithdrawSession } from './hooks/use-deposit-withdraw-session'
import type { DepositWithdrawShieldReview } from './hooks/use-deposit-withdraw-shield-review'

export type DepositWithdrawModel = DepositWithdrawSession &
  DepositWithdrawCatalog &
  DepositWithdrawSelection &
  DepositWithdrawQuote &
  DepositWithdrawShieldReview
