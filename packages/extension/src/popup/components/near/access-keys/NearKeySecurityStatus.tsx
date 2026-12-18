import { useTranslation } from '@/i18n'
import type { nearAccessKeyMessages } from '@/i18n/messages/near-access-key'
import type { NearKeySecurityState } from './types'

const STATUS_LABEL = {
  classical: 'securityClassical',
  'quantum-ready': 'securityQuantumReady',
  'post-quantum-protected': 'securityPostQuantum'
} as const satisfies Record<NearKeySecurityState, keyof typeof nearAccessKeyMessages>

export function NearKeySecurityStatus({ status }: { readonly status: NearKeySecurityState }) {
  const { t } = useTranslation()
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-white/10 px-2 py-0.5 text-xs text-foreground">
      {t(`nearAccessKey.${STATUS_LABEL[status]}`)}
    </span>
  )
}
