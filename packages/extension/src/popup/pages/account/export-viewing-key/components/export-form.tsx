import { useTranslation } from '@/i18n'
import type { FormEvent } from 'react'
import { NETWORKS } from '@/config/networks'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import type { Network } from '@/types'

export function ExportForm({
  accountName,
  network,
  password,
  viewingKey,
  error,
  exporting,
  onPasswordChange,
  onReveal,
  onCopy
}: {
  readonly accountName: string
  readonly network: Network
  readonly password: string
  readonly viewingKey: string
  readonly error: string
  readonly exporting: boolean
  readonly onPasswordChange: (value: string) => void
  readonly onReveal: (event: FormEvent<HTMLFormElement>) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation()

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={onReveal}>
      <div className="page-content space-y-5">
        <p className="break-words text-sm text-muted">
          {accountName} · {NETWORKS[network].name}
        </p>
        <TransactionNotice message={t('account.viewingKeyWarning')} />
        {viewingKey ? (
          <div className="select-all break-all rounded-xl border border-border bg-card p-4 font-mono text-xs leading-5">
            {viewingKey}
          </div>
        ) : (
          <div>
            <label htmlFor="viewing-key-password" className="mb-2 block text-sm text-muted">
              {t('account.walletPassword')}
            </label>
            <Input
              id="viewing-key-password"
              type="password"
              autoComplete="current-password"
              className="h-[46px] rounded-xl"
              value={password}
              disabled={exporting}
              onChange={event => onPasswordChange(event.target.value)}
            />
          </div>
        )}
        {error && <InlineError message={error} />}
      </div>
      <div className="page-footer">
        {viewingKey ? (
          <Button type="button" className="h-[45px] w-full" onClick={onCopy}>
            {t('account.copyViewingKey')}
          </Button>
        ) : (
          <Button
            type="submit"
            variant="destructive"
            className="h-[45px] w-full"
            disabled={!password}
            isLoading={exporting}
          >
            {t('account.revealViewingKey')}
          </Button>
        )}
      </div>
    </form>
  )
}
