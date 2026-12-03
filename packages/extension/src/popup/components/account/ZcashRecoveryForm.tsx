import { useId, useState } from 'react'
import { parseZcashBirthdayHeightInput } from '@/core/wallet/birthday-height'
import { recoverZcashRange } from '@/popup/services/zcash-settings-client'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

type Props = {
  walletId: string
  accountId: string
}

export function ZcashRecoveryForm({ walletId, accountId }: Props) {
  const inputId = useId()
  const [startInput, setStartInput] = useState('')
  const [endInput, setEndInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string>()
  const [error, setError] = useState<string>()
  const start = parseZcashBirthdayHeightInput(startInput)
  const end = parseZcashBirthdayHeightInput(endInput)
  const valid = start !== null && end !== null && start <= end

  async function submit() {
    if (busy || !valid) return
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    try {
      const checkedThrough = await recoverZcashRange({ walletId, accountId }, start, end)
      setResult(
        checkedThrough === end
          ? `Checked through block ${checkedThrough.toLocaleString()}.`
          : `Checked through block ${checkedThrough.toLocaleString()}. Resume to check the rest.`
      )
      if (checkedThrough !== end) setStartInput(String(checkedThrough + 1))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Zcash recovery failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="space-y-1.5">
        <label className="text-sm" htmlFor={inputId}>
          Start block
        </label>
        <Input
          id={inputId}
          value={startInput}
          onChange={event => setStartInput(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          inputMode="numeric"
        />
      </div>
      <div className="space-y-1.5">
        <label className="text-sm" htmlFor={`${inputId}-end`}>
          End block
        </label>
        <Input
          id={`${inputId}-end`}
          value={endInput}
          onChange={event => setEndInput(event.target.value)}
          autoComplete="off"
          disabled={busy}
          inputMode="numeric"
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {result && (
        <p role="status" className="text-sm text-muted">
          {result}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={busy || !valid}>
        {busy ? 'Scanning…' : 'Scan missing blocks'}
      </Button>
    </form>
  )
}
