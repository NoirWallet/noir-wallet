import { InlineError } from '@/popup/components/common/InlineError'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import {
  nearAccessKeysPath,
  readNearAccessKeyScope
} from '@/popup/pages/near/access-keys/access-key-screen'

export function NearKeyUnsupportedHint({
  className,
  walletId,
  accountId,
  hasEd25519Key
}: {
  readonly className?: string
  readonly walletId?: string | null
  readonly accountId?: string | null
  readonly hasEd25519Key?: boolean
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const switchKey = hasEd25519Key === true
  const text = t(
    switchKey ? 'onboarding.nearKeyUnsupportedSwitch' : 'onboarding.nearKeyUnsupported'
  )
  const scope = readNearAccessKeyScope(walletId ?? null, accountId ?? null)
  if (!scope) return <InlineError tone="warning" message={text} className={className} />
  const path = nearAccessKeysPath(scope)
  return (
    <InlineError
      tone="warning"
      className={className}
      message={
        <>
          {text}{' '}
          <button
            type="button"
            data-near-access-keys-path={path}
            onClick={() => navigate(path)}
            className="inline cursor-pointer border-0 bg-transparent p-0 text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {t(switchKey ? 'nearAccessKey.switchKey' : 'nearAccessKey.addKey')}
          </button>
        </>
      }
    />
  )
}
