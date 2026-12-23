import { useState } from 'react'

/** Phone hint: the wallet runs in desktop Chrome; copy the link and install it from a computer. */
export function DeskNote({ dim = false }: { dim?: boolean }) {
  const [copied, setCopied] = useState(false)

  const copy = () => {
    navigator.clipboard?.writeText(window.location.href).then(
      () => setCopied(true),
      () => undefined
    )
  }

  return (
    <div className="desk-note" data-dim={dim ? '' : undefined}>
      <span>
        Noir Wallet runs in desktop Chrome. Open this page on your computer to install it.
      </span>
      <button className="btn btn-ghost btn-sm" type="button" onClick={copy}>
        {copied ? 'Link copied' : 'Copy link'}
      </button>
    </div>
  )
}
