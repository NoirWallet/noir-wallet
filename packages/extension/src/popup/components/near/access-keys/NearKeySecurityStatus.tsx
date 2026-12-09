import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import type { NearKeySecurityState } from './types'

const STATUS_LABEL = {
  classical: 'securityClassical',
  'quantum-ready': 'securityQuantumReady',
  'post-quantum-protected': 'securityPostQuantum'
} as const satisfies Record<NearKeySecurityState, keyof typeof nearAccessKeyMessages>

export function NearKeySecurityStatus({ status }: { readonly status: NearKeySecurityState }) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-white/10 px-2 py-0.5 text-xs text-foreground">
      {t(STATUS_LABEL[status])}
    </span>
  )
}
