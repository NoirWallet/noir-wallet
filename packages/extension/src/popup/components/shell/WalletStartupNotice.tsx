import { TELEGRAM_SUPPORT_URL } from '@/config/social-links'
import { InlineError } from '../common/InlineError'

export function WalletStartupNotice({
  onRetry,
  retrying
}: {
  readonly onRetry: () => void
  readonly retrying: boolean
}) {
  return (
    <main className="page-container">
      <header className="flex h-14 shrink-0 items-center justify-center px-4">
        <h1 className="text-lg font-medium text-foreground">Noir Wallet</h1>
      </header>
      <div className="page-content space-y-4 pt-4">
        <InlineError
          message="Couldn't open your wallet."
          onRetry={onRetry}
          retrying={retrying}
          tone="muted"
        />
        <a
          className="text-xs text-primary"
          href={TELEGRAM_SUPPORT_URL}
          target="_blank"
          rel="noreferrer"
        >
          Get help
        </a>
      </div>
    </main>
  )
}
