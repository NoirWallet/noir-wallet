import { useAccountDataStore } from '@/store/account-data-store'
import type { useForm } from './use-form'
import { resolveMigrationStatus } from '../utils/status'

export function useStatus(form: ReturnType<typeof useForm>) {
  const transaction = useAccountDataStore(state =>
    form.result?.accountKey && form.result.transactionId
      ? state
          .getTransactions(form.result.accountKey)
          .find(record => record.id === form.result?.transactionId)
      : undefined
  )

  return {
    transaction,
    ...resolveMigrationStatus({
      busy: form.busy,
      result: form.result,
      attempt: form.attempt,
      transaction
    })
  }
}
