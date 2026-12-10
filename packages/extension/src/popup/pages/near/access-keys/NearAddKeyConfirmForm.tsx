import { InlineError } from '@/popup/components/common/InlineError'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import type { NearAccessKeyCopyKey } from './access-key-client'

export function NearAddKeyConfirmForm({
  password,
  busy,
  errorKey,
  onPassword,
  onSubmit
}: {
  readonly password: string
  readonly busy: boolean
  readonly errorKey: NearAccessKeyCopyKey | null
  readonly onPassword: (value: string) => void
  readonly onSubmit: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={event => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="page-content">
        <WalletPasswordField
          id="near-add-key-password"
          label={t('enterPassword')}
          placeholder={t('walletPassword')}
          value={password}
          disabled={busy}
          invalid={errorKey === 'incorrectPassword'}
          onChange={onPassword}
          onEnter={() => undefined}
        />
        {errorKey ? <InlineError message={t(errorKey)} /> : null}
      </div>
      <div className="page-footer">
        <Button
          type="submit"
          className="h-[45px] w-full"
          disabled={password.length === 0 || busy}
          isLoading={busy}
        >
          {t(busy ? 'confirmingOnNear' : 'addKey')}
        </Button>
      </div>
    </form>
  )
}
