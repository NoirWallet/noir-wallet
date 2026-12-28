import type { AdapterFamily } from '@/config/multichain-feature-flags'

export function transferMessages<Family extends AdapterFamily>(family: Family) {
  const route = family.toUpperCase() as Uppercase<Family>
  return {
    prepare: `PREPARE_${route}_TRANSFER`,
    pending: `GET_PENDING_${route}_TRANSFER`,
    approve: `APPROVE_${route}_TRANSFER`,
    reject: `REJECT_${route}_TRANSFER`,
    resume: `RESUME_${route}_TRANSFER`
  } as const
}

type TransferMessages<Family extends AdapterFamily> = ReturnType<typeof transferMessages<Family>>
export type TransferMessage<Family extends AdapterFamily> =
  TransferMessages<Family>[keyof TransferMessages<Family>]
