import { useEffect, useState } from 'react'

import { Button } from '../ui/button'
import { Input } from '../ui/input'

export type DerivationPageParseResult =
  | { readonly ok: true; readonly page: number }
  | { readonly ok: false; readonly message: string }

export function DerivationIndexPager(props: {
  readonly page: number
  readonly pageCount: number
  readonly disabled: boolean
  readonly onPage: (page: number) => void
  readonly parsePage: (text: string) => DerivationPageParseResult
}) {
  const [pageText, setPageText] = useState(String(props.page))
  const parsed = props.parsePage(pageText)

  useEffect(() => {
    setPageText(String(props.page))
  }, [props.page])

  const go = () => {
    if (parsed.ok) props.onPage(parsed.page)
  }

  return (
    <div className="space-y-1">
      <div className="flex flex-nowrap items-center justify-between gap-1">
        <Button
          size="sm"
          variant="outline"
          className="h-8 shrink-0 px-2 text-xs disabled:pointer-events-auto disabled:!cursor-not-allowed disabled:opacity-25"
          disabled={props.disabled || props.page <= 1}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            if (props.page > 1) props.onPage(props.page - 1)
          }}
        >
          Previous
        </Button>
        <div className="flex min-w-0 items-center justify-center gap-1">
          <Input
            aria-label="Page"
            inputMode="numeric"
            autoComplete="off"
            className="h-8 w-16 px-2 text-xs disabled:pointer-events-auto disabled:opacity-25"
            value={pageText}
            disabled={props.disabled}
            aria-invalid={!parsed.ok}
            onChange={event => setPageText(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') go()
            }}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 px-2 text-xs disabled:pointer-events-auto disabled:!cursor-not-allowed disabled:opacity-25"
            disabled={props.disabled || !parsed.ok}
            onMouseDown={event => event.preventDefault()}
            onClick={go}
          >
            Go
          </Button>
          <span className="shrink-0 text-xs text-muted">/ {props.pageCount}</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8 shrink-0 px-2 text-xs disabled:pointer-events-auto disabled:!cursor-not-allowed disabled:opacity-25"
          disabled={props.disabled || props.page >= props.pageCount}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            if (props.page < props.pageCount) props.onPage(props.page + 1)
          }}
        >
          Next
        </Button>
      </div>
      {!parsed.ok && <p className="text-xs text-danger">{parsed.message}</p>}
    </div>
  )
}
