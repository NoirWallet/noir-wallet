import { useEffect, useRef, type MouseEvent } from 'react'
import type { ScratchCampaign } from './api'
import { rulesContent, type RulesTextPart } from './view'

function RulesText({ value }: { readonly value: string | readonly RulesTextPart[] }) {
  if (typeof value === 'string') return value
  return value.map((part, index) =>
    part.bold ? (
      <strong key={`${part.text}-${index}`} className="font-bold">
        {part.text}
      </strong>
    ) : (
      <span key={`${part.text}-${index}`}>{part.text}</span>
    )
  )
}

function rulesTextKey(value: string | readonly RulesTextPart[]): string {
  return typeof value === 'string' ? value : value.map(part => part.text).join('')
}

export function RulesDialog({
  open,
  campaign,
  onClose
}: {
  readonly open: boolean
  readonly campaign: ScratchCampaign | null
  readonly onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const rules = rulesContent(campaign)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      className="relative m-auto max-h-[min(80vh,720px)] w-[min(611px,calc(100vw-32px))] overflow-hidden rounded-[20px] border-0 bg-[#212127] p-0 text-white shadow-[-1px_11px_24px_0_#0000001a,-4px_44px_44px_0_#00000017] backdrop:bg-black/64"
      aria-labelledby="xs-rules-title"
      onClose={onClose}
      onClick={closeOnBackdrop}
    >
      <button
        type="button"
        className="absolute top-4 right-4 z-[1] grid size-8 cursor-pointer place-items-center rounded-lg border-0 bg-transparent p-0 text-[#d9d9d9] hover:bg-[#ffffff14] hover:text-white focus-visible:bg-[#ffffff14] focus-visible:text-white"
        aria-label="Close"
        onClick={onClose}
      >
        <svg
          className="size-[18px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
      <div className="max-h-[min(80vh,720px)] overflow-y-auto px-6 pt-[30px] pb-8">
        <h2
          className="pr-9 font-[Jost,'DM_Sans',system-ui,sans-serif] text-lg font-semibold"
          id="xs-rules-title"
        >
          How It Works
        </h2>
        <div className="mt-4 mb-3.5 h-px w-full bg-white/10" aria-hidden="true" />
        {rules.intro.map(paragraph => (
          <p
            key={rulesTextKey(paragraph)}
            className="!mt-3 text-sm font-light leading-[1.5] text-white"
          >
            <RulesText value={paragraph} />
          </p>
        ))}
        {rules.sections.map(section => (
          <section key={section.title}>
            <h3 className="!mt-[18px] !mb-2 text-base font-bold leading-[1.5] text-[#00d18a]">
              {section.title}
            </h3>
            <ul className="!list-disc !pl-[21px] text-sm font-light leading-[1.5] text-white">
              {section.items.map(item => (
                <li key={`${item.lead ?? ''}${rulesTextKey(item.text)}`}>
                  {item.lead ? <strong className="font-medium">{item.lead} </strong> : null}
                  <RulesText value={item.text} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </dialog>
  )
}
