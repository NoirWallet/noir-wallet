import { Button } from '@/popup/components/ui/button'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import type { NearKeyOpPhase } from './types'

const PHASE_LABEL = {
  adding: 'addingKey',
  confirming: 'confirmingOnNear'
} as const satisfies Record<NearKeyOpPhase, keyof typeof nearAccessKeyMessages>

export function NearKeyOpProgress({ phase }: { readonly phase: NearKeyOpPhase }) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <Button type="button" className="h-[45px] w-full" isLoading>
      {t(PHASE_LABEL[phase])}
    </Button>
  )
}
