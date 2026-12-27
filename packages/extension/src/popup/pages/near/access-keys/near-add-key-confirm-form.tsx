import { InlineError } from '@/popup/components/common/InlineError'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import { useTranslation } from '@/i18n'
import type { NearAccessKeyCopyKey } from '@/services/chains/near/near-access-key-client'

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
  const { t } = useTranslation()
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
          label={t('nearAccessKey.enterPassword')}
          placeholder={t('nearAccessKey.walletPassword')}
          value={password}
          disabled={busy}
          invalid={errorKey === 'incorrectPassword'}
          onChange={onPassword}
          onEnter={() => undefined}
        />
        {errorKey ? <InlineError message={t(`nearAccessKey.${errorKey}`)} /> : null}
      </div>
      <div className="page-footer">
        <Button
          type="submit"
          className="h-[45px] w-full"
          disabled={password.length === 0 || busy}
          isLoading={busy}
        >
          {t(busy ? 'nearAccessKey.confirmingOnNear' : 'nearAccessKey.addKey')}
        </Button>
      </div>
    </form>
  )
}
