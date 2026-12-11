import { cn } from '@/lib/utils'
import { InlineError } from '@/popup/components/common/InlineError'
import { useOnboardingTranslation } from '@/popup/components/onboarding/useOnboardingTranslation'
import { useNavigate } from '@/popup/provider/Router'
import {
  nearAccessKeysPath,
  readNearAccessKeyScope
} from '@/popup/pages/near/access-keys/access-key-screen'

export function NearKeyUnsupportedHint({
  className,
  walletId,
  accountId
}: {
  readonly className?: string
  readonly walletId?: string | null
  readonly accountId?: string | null
}) {
  const { t } = useOnboardingTranslation()
  const { navigate } = useNavigate()
  const text = t('nearKeyUnsupported')
  const scope = readNearAccessKeyScope(walletId ?? null, accountId ?? null)
  if (!scope) return <InlineError tone="warning" message={text} className={className} />
  const path = nearAccessKeysPath(scope)
  return (
    <button
      type="button"
      className={cn('block w-full text-left underline', className)}
      data-near-access-keys-path={path}
      onClick={() => navigate(path)}
    >
      <InlineError tone="warning" message={text} />
    </button>
  )
}
