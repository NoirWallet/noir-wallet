import type { ReactNode } from 'react'

/** The quantum tracker's line icons, drawn for its design; the rest of the site uses Icon.tsx */
const SHAPES = {
  download: <path d="M12 2v13m-5-5 5 5 5-5M4 15v5h16v-5" />,
  alert: (
    <path d="M11 4a1.2 1.2 0 0 1 2 0l9 15a1.2 1.2 0 0 1-1 2H3a1.2 1.2 0 0 1-1-2ZM12 9v5m0 3v.3" />
  ),
  shield: (
    <>
      <path d="M12 2c2 1.6 6 3 9 3v6c0 5.3-4.3 9-9 11-4.7-2-9-5.7-9-11V5c3 0 7-1.4 9-3Z" />
      <path d="m8 12 2.8 2.8L16 9" />
    </>
  ),
  compare: <path d="M3 20V9h4v11zm7 0V3h4v17zm7 0v-7h4v7z" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="7.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="13" height="13" rx="3" />
      <path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 11v5m0-9v.3" />
    </>
  ),
  left: <path d="m15 5-7 7 7 7" />,
  right: <path d="m9 5 7 7-7 7" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  plus: <path d="M5 12h14M12 5v14" />,
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,
  check: <path d="m4 12 5 5L20 6" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <ellipse cx="12" cy="12" rx="4" ry="9.5" />
      <path d="M3 9h18M3 15h18" />
    </>
  ),
  keys: (
    <>
      <circle cx="8" cy="8" r="5" />
      <path d="m12 12 9 9m-3-3 3-3M15 15l2-2" />
    </>
  ),
  update: <path d="M4 10a8 8 0 0 1 15-2l2 2V4m0 6h-6m5 4A8 8 0 0 1 5 16l-2-2v6m0-6h6" />,
  chrome: (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 7.8h8.7M8.4 14 4 6.3m11.6 7.9L11.3 22" />
    </>
  ),
  atom: (
    <>
      <ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(-40 12 12)" />
      <ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(40 12 12)" />
      <circle cx="12" cy="12" r="1" />
    </>
  )
} satisfies Record<string, ReactNode>

export type PqIconName = keyof typeof SHAPES

export function PqIcon({ name, size = 18 }: { name: PqIconName; size?: number }) {
  return (
    <svg
      className="pq-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {SHAPES[name]}
    </svg>
  )
}
