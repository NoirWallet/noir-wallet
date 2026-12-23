/**
 * What the install links open on a phone or tablet (walletLinkProps in walletStore.ts), where the
 * wallet can't be installed: where it runs, and a button that sends the site's link to a computer.
 */
import './computer-note.css'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { SITE_NAME, SITE_URL } from '../seo'
import { MOBILE_APP_PLANNED } from './content'
import { Icon } from './Icon'
import { COMPUTER_NEEDED } from './walletStore'

/** Clicks on the dimmed page around the note close it */
function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target === event.currentTarget) event.currentTarget.close()
}

export function ComputerNote() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const open = () => {
      const note = dialog.current
      if (!note || note.open) return
      setCopied(false)
      note.showModal()
      // Focus on the note itself, so its close button doesn't start out with a focus ring
      note.focus()
    }
    window.addEventListener(COMPUTER_NEEDED, open)
    return () => window.removeEventListener(COMPUTER_NEEDED, open)
  }, [])

  const canShare = typeof navigator.share === 'function'

  const sendLink = async () => {
    if (canShare) {
      try {
        await navigator.share({ title: SITE_NAME, url: SITE_URL })
        return
      } catch (error) {
        // Closing the share sheet is a choice; anything else falls back to copying
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    // Without a clipboard the address in the text is still there to type in
    await navigator.clipboard?.writeText(SITE_URL).then(
      () => setCopied(true),
      () => undefined
    )
  }

  return (
    <dialog
      ref={dialog}
      className="cn"
      tabIndex={-1}
      aria-labelledby="cn-title"
      onClick={closeOnBackdrop}
    >
      <div className="cn-in">
        <h2 id="cn-title">Noir Runs on a Computer</h2>
        <p>
          It’s an extension for desktop Chrome. Open <b>{SITE_URL.replace('https://', '')}</b> on
          your computer to install it.
        </p>
        <button type="button" className="btn" onClick={() => void sendLink()}>
          {copied ? 'Link copied' : canShare ? 'Send link to your computer' : 'Copy link'}
        </button>
        <p className="cn-fine">
          Phone browsers that run extensions, such as Mises or Kiwi, aren’t supported: your balance
          may not sync there. A mobile app is planned for {MOBILE_APP_PLANNED}.
        </p>
        <button
          type="button"
          className="cn-close"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </div>
    </dialog>
  )
}
