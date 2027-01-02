import { useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'

import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

export type DerivationEditResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

function indexDraftInRange(text: string, min: number, max: number): boolean {
  if (!/^(0|[1-9][0-9]*)$/.test(text)) return false
  const value = Number(text)
  return Number.isSafeInteger(value) && value >= min && value <= max
}

export function DerivationPathEditor(props: {
  readonly prefix: string
  readonly suffix: string
  readonly indexText: string
  readonly prefixLocked: boolean
  readonly indexLocked: boolean
  readonly stepMin: number
  readonly stepMax: number
  readonly disabled: boolean
  readonly confirmPrefix: (prefixDraft: string, indexDraft: string) => DerivationEditResult
  readonly commitIndex: (indexDraft: string, prefixDraft: string) => DerivationEditResult
  readonly stepIndex: (
    direction: -1 | 1,
    indexText: string,
    prefixDraft: string
  ) => DerivationEditResult
}) {
  const [editing, setEditing] = useState(false)
  const [prefixDraft, setPrefixDraft] = useState(props.prefix)
  const [indexDraft, setIndexDraft] = useState(props.indexText)
  const [pathError, setPathError] = useState('')
  const [indexError, setIndexError] = useState('')
  const pathInputRef = useRef<HTMLInputElement>(null)
  const committedIndex = Number(props.indexText)
  const atMin = Number.isSafeInteger(committedIndex) && committedIndex === props.stepMin
  const atMax = Number.isSafeInteger(committedIndex) && committedIndex === props.stepMax
  const indexValid = indexDraftInRange(indexDraft, props.stepMin, props.stepMax)
  const visiblePrefix = editing ? prefixDraft : props.prefix
  const prefixForCommit = () => (editing ? prefixDraft : props.prefix)

  useEffect(() => {
    setEditing(false)
    setPathError('')
    setPrefixDraft(props.prefix)
  }, [props.prefix])

  useEffect(() => {
    setIndexDraft(props.indexText)
    setIndexError('')
  }, [props.indexText])

  useEffect(() => {
    if (editing) pathInputRef.current?.focus()
  }, [editing])

  const confirmPrefix = () => {
    if (props.prefixLocked || props.disabled || !editing) return
    const result = props.confirmPrefix(prefixDraft, indexDraft)
    if (!result.ok) {
      setPathError(result.message)
      return
    }
    setPathError('')
    setEditing(false)
  }

  const commitIndex = () => {
    if (props.disabled || props.indexLocked) return
    const result = props.commitIndex(indexDraft, prefixForCommit())
    if (!result.ok) {
      setIndexError(result.message)
      return
    }
    setIndexError('')
  }

  const stepIndex = (direction: -1 | 1) => {
    if (props.disabled || props.indexLocked) return
    const result = props.stepIndex(direction, props.indexText, prefixForCommit())
    if (!result.ok) {
      setPathError(result.message)
      return
    }
    setPathError('')
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <Input
          ref={pathInputRef}
          aria-label="Derivation path"
          autoComplete="off"
          className="h-8 min-w-0 flex-1 px-2 font-mono text-xs disabled:pointer-events-auto disabled:opacity-25"
          value={visiblePrefix}
          disabled={props.disabled || props.prefixLocked || !editing}
          aria-invalid={pathError !== ''}
          onChange={event => setPrefixDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') confirmPrefix()
          }}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8 w-8 shrink-0 px-0 disabled:pointer-events-auto disabled:!cursor-not-allowed disabled:opacity-25"
          disabled={props.disabled || props.prefixLocked}
          aria-label={editing ? 'Confirm derivation path' : 'Edit derivation path'}
          onClick={() => {
            if (props.prefixLocked || props.disabled) return
            if (!editing) {
              setPrefixDraft(props.prefix)
              setPathError('')
              setEditing(true)
              return
            }
            confirmPrefix()
          }}
        >
          <Icon icon={editing ? 'lucide:check' : 'lucide:pencil'} width={16} />
        </Button>
        <span className="shrink-0 text-xs text-muted">/</span>
        <div
          className={cn(
            'flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border bg-card',
            indexValid ? 'border-input focus-within:border-ring' : 'border-destructive'
          )}
        >
          <Input
            aria-label="Index"
            inputMode="numeric"
            autoComplete="off"
            className="h-8 w-28 shrink-0 border-0 bg-transparent px-2 font-mono text-xs shadow-none focus-visible:ring-0 disabled:pointer-events-auto disabled:opacity-25 md:text-xs"
            value={indexDraft}
            disabled={props.disabled || props.indexLocked}
            aria-invalid={!indexValid}
            onChange={event => setIndexDraft(event.target.value)}
            onBlur={event => {
              // The mode select sits outside this editor. Moving to it is not a commit.
              if (event.relatedTarget instanceof HTMLSelectElement) return
              commitIndex()
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') commitIndex()
            }}
          />
          <span className="flex w-6 flex-col border-l border-input">
            <button
              type="button"
              className="flex min-h-0 flex-1 items-center justify-center text-muted enabled:hover:text-foreground disabled:!cursor-not-allowed disabled:opacity-25"
              aria-label="Increase index"
              disabled={props.disabled || props.indexLocked || atMax}
              onMouseDown={event => event.preventDefault()}
              onClick={() => stepIndex(1)}
            >
              <Icon icon="lucide:chevron-up" width={12} />
            </button>
            <button
              type="button"
              className="flex min-h-0 flex-1 items-center justify-center border-t border-input text-muted enabled:hover:text-foreground disabled:!cursor-not-allowed disabled:opacity-25"
              aria-label="Decrease index"
              disabled={props.disabled || props.indexLocked || atMin}
              onMouseDown={event => event.preventDefault()}
              onClick={() => stepIndex(-1)}
            >
              <Icon icon="lucide:chevron-down" width={12} />
            </button>
          </span>
        </div>
        {props.suffix !== '' && (
          <span className="shrink-0 font-mono text-xs text-muted">{props.suffix}</span>
        )}
      </div>
      {pathError !== '' && <p className="text-xs text-danger">{pathError}</p>}
      {indexError !== '' && <p className="text-xs text-danger">{indexError}</p>}
    </div>
  )
}
