import { InlineError } from '@/popup/components/common/InlineError'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'

export function NearKeyUnsupportedHint({ className }: { readonly className?: string }) {
  const { t } = useOnboardingTranslation()
  return <InlineError tone="warning" message={t('nearKeyUnsupported')} className={className} />
}
