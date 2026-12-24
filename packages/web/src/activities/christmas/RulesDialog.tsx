import { useEffect, useRef, type MouseEvent } from 'react'

const SECTIONS = [
  {
    title: 'How to Join',
    items: [
      'Connect your Noir Wallet on this page.',
      'See the codes from your past verified shields.',
      'Share the ready-made post to unlock them (+1 bonus).',
      'Scratch each code — or submit all at once.',
      'Every further $44 shielded in one transaction adds a code.'
    ]
  },
  {
    title: 'Eligibility',
    items: [
      "Every full $44 in a single shield earns one code; leftovers don't carry over.",
      'Each code works once, only for the wallet that earned it.',
      "Shielding, unshielding, and re-shielding the same funds doesn't earn new codes.",
      'Dollar value is fixed at the time of each shield.'
    ]
  },
  {
    title: 'Privacy & Security',
    items: [
      'Your post never reveals your wallet address or balance.',
      'Noir never asks for your seed phrase or private key.',
      'We never DM you first, and never ask you to "claim" via Telegram or a link.'
    ]
  },
  {
    title: 'Disclaimer',
    items: [
      'Codes expire when the campaign ends, or earlier if the pool runs out.',
      'Odds and the total prize pool are published above.',
      'Random prizes tied to deposits may fall under lottery rules in some countries.'
    ]
  }
] as const

export function RulesDialog({
  open,
  onClose
}: {
  readonly open: boolean
  readonly onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)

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
      className="relative m-auto w-[min(611px,calc(100vw-32px))] rounded-[20px] border-0 bg-[#212127] p-0 text-white shadow-[-1px_11px_24px_0_#0000001a,-4px_44px_44px_0_#00000017] backdrop:bg-black/64"
      aria-labelledby="xs-rules-title"
      onClose={onClose}
      onClick={closeOnBackdrop}
    >
      <div className="px-6 pt-[30px] pb-8">
        <button
          type="button"
          className="absolute top-4 right-4 grid size-8 cursor-pointer place-items-center rounded-lg border-0 bg-transparent p-0 text-[#d9d9d9] hover:bg-[#ffffff14] hover:text-white focus-visible:bg-[#ffffff14] focus-visible:text-white"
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
        <h2
          className="pr-9 font-[Jost,'DM_Sans',system-ui,sans-serif] text-lg font-semibold"
          id="xs-rules-title"
        >
          How it works & rules
        </h2>
        <img
          className="mt-4 mb-3.5 h-px w-full"
          src="/activities/christmas/rules-divider.svg"
          alt=""
        />
        {SECTIONS.map(section => (
          <section key={section.title}>
            <h3 className="!mt-[18px] !mb-2 text-base font-bold leading-[1.5] text-[#00d18a]">
              {section.title}
            </h3>
            <ul className="!list-disc !pl-[21px] text-sm font-light leading-[1.5] text-white">
              {section.items.map(item => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </dialog>
  )
}
