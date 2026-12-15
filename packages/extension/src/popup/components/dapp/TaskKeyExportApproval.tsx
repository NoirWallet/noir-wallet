import { useState, type ComponentProps } from 'react'
import { MIN_TASK_KEYS_PASSWORD_LENGTH } from '@noir-wallet/bsc-trade'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { submitApprovalWindow } from '@/popup/services/approval-submit'
import { downloadTextFile } from '@/popup/services/download-file'
import { getPrivateKeyExportErrorMessage } from '@/popup/services/private-key-export'
import { taskRequestLine } from '@/popup/services/task-authorizations'
import {
  filePasswordProblem,
  readTaskKeyExportView,
  readTaskKeyFile,
  taskKeyFileName
} from '@/popup/services/task-key-export'
import { InlineError } from '../common/InlineError'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'

interface TaskKeyExportApprovalProps {
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly requestId: string
  readonly onCancel: () => void
}

interface ExportedFile {
  readonly name: string
  readonly text: string
}

function saveFile({ name, text }: ExportedFile): void {
  downloadTextFile(name, text, 'application/json')
}

function EncryptionChoice({
  encrypt,
  disabled,
  onChange
}: {
  readonly encrypt: boolean
  readonly disabled: boolean
  readonly onChange: (encrypt: boolean) => void
}) {
  const option = (value: boolean, label: string) => {
    const selected = encrypt === value
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={disabled}
        onClick={() => onChange(value)}
        className={cn(
          'flex h-12 w-full items-center gap-3 rounded-lg border px-4 text-left text-sm transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          selected
            ? 'border-primary bg-primary/10 font-medium text-foreground'
            : 'border-white/10 bg-card text-muted hover:bg-accent'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded-full border-2',
            selected ? 'border-primary' : 'border-muted'
          )}
        >
          {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
        </span>
        {label}
      </button>
    )
  }
  return (
    <div role="radiogroup" aria-label="Key file" className="space-y-2">
      {option(true, 'Encrypt the file with a password')}
      {option(false, "Don't encrypt")}
    </div>
  )
}

function PasswordField({
  id,
  label,
  onChange,
  ...input
}: Omit<ComponentProps<typeof Input>, 'onChange' | 'type'> & {
  readonly id: string
  readonly label: string
  readonly onChange: (value: string) => void
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm text-muted">
        {label}
      </label>
      <Input
        {...input}
        id={id}
        type="password"
        onChange={event => onChange(event.target.value)}
        className="h-[42px] rounded-xl"
      />
    </div>
  )
}

function ExportedKeys({ file }: { readonly file: ExportedFile }) {
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button variant="outline" className="flex-1" onClick={() => saveFile(file)} size="lg">
            Save again
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => window.close()}
            size="lg"
          >
            Done
          </Button>
        </div>
      }
    >
      <header className="space-y-1">
        <h1 className="text-lg font-semibold">Keys exported</h1>
        <p className="text-sm text-muted">
          Saved to your downloads as{' '}
          <span className="font-mono whitespace-nowrap text-foreground">{file.name}</span>.
        </p>
      </header>
    </ApprovalWindowLayout>
  )
}

export function TaskKeyExportApproval(props: TaskKeyExportApprovalProps) {
  const view = readTaskKeyExportView(props.data)
  const [encrypt, setEncrypt] = useState(true)
  const [filePassword, setFilePassword] = useState('')
  const [filePasswordAgain, setFilePasswordAgain] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exported, setExported] = useState<ExportedFile | null>(null)
  const problem = encrypt ? filePasswordProblem(filePassword, filePasswordAgain) : null
  const ready = view !== null && problem === null && password !== ''
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value)
    setError(null)
  }

  const exportKeys = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const answer = await submitApprovalWindow(props.requestId, {
        password,
        filePassword: encrypt ? filePassword : null
      })
      const file = { name: taskKeyFileName(view.taskSequence), text: readTaskKeyFile(answer) }
      saveFile(file)
      setExported(file)
    } catch (reason) {
      setError(getPrivateKeyExportErrorMessage(reason))
      setBusy(false)
    }
  }

  if (exported) return <ExportedKeys file={exported} />
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={props.onCancel}
            disabled={busy}
            size="lg"
          >
            Cancel
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => void exportKeys()}
            isLoading={busy}
            disabled={!ready || busy}
            size="lg"
          >
            Export
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          action="Export keys"
          description={view ? taskRequestLine(view, 'BSC') : 'Review this request.'}
          tone="caution"
        />
        {view ? (
          <>
            <WarningBox>Anyone with these keys can move everything on these addresses.</WarningBox>
            <ApprovalDetailCard title="Task addresses">
              <div className="max-h-32 space-y-2 overflow-y-auto text-sm">
                {view.legs.map(leg => (
                  <div key={leg.legIndex} className="flex justify-between gap-3">
                    <span className="text-muted">Task address {leg.legIndex + 1}</span>
                    <span className="font-mono" title={leg.address}>
                      {formatSortAddress(leg.address)}
                    </span>
                  </div>
                ))}
              </div>
            </ApprovalDetailCard>
            <EncryptionChoice
              encrypt={encrypt}
              disabled={busy}
              onChange={value => {
                setEncrypt(value)
                setError(null)
              }}
            />
            {encrypt ? (
              <>
                <PasswordField
                  id="task-key-file-password"
                  label="File password"
                  value={filePassword}
                  disabled={busy}
                  autoComplete="new-password"
                  placeholder={`At least ${MIN_TASK_KEYS_PASSWORD_LENGTH} characters`}
                  onChange={edit(setFilePassword)}
                />
                <PasswordField
                  id="task-key-file-password-again"
                  label="Confirm file password"
                  value={filePasswordAgain}
                  disabled={busy}
                  autoComplete="new-password"
                  placeholder="Type it again"
                  onChange={edit(setFilePasswordAgain)}
                />
                {problem && filePasswordAgain !== '' ? (
                  <p className="text-xs text-danger">{problem}</p>
                ) : null}
              </>
            ) : null}
            <PasswordField
              id="task-key-export-password"
              label="Wallet password"
              value={password}
              disabled={busy}
              autoComplete="current-password"
              placeholder="Wallet password"
              onChange={edit(setPassword)}
              onKeyDown={event => event.key === 'Enter' && void exportKeys()}
            />
            {error ? <InlineError message={error} /> : null}
          </>
        ) : (
          <WarningBox>The key export request is invalid or expired.</WarningBox>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
