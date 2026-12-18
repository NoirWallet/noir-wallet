import { Button } from '@/popup/components/ui/button'
import { useTranslation } from '@/i18n'
import type { nearAccessKeyMessages } from '@/i18n/messages/near-access-key'
import type { NearKeyOpPhase } from './types'

const PHASE_LABEL = {
  adding: 'addingKey',
  confirming: 'confirmingOnNear'
} as const satisfies Record<NearKeyOpPhase, keyof typeof nearAccessKeyMessages>

export function NearKeyOpProgress({ phase }: { readonly phase: NearKeyOpPhase }) {
  const { t } = useTranslation()
  return (
    <Button type="button" className="h-[45px] w-full" isLoading>
      {t(`nearAccessKey.${PHASE_LABEL[phase]}`)}
    </Button>
  )
}
