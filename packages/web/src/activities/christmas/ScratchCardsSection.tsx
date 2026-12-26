import { openXIntent } from '../shared/x-intent'
import type { ScratchCampaign } from './api'
import {
  cardsForDisplay,
  remainingReadyCodes,
  sessionHasCards,
  type ScratchSession
} from './session'
import { ScratchCard } from './ScratchCard'
import { postPreviewText, postText } from './view'

const POST_HIGHLIGHT = /(@noir_wallet|zknoir\.com\/campaign\/christmas)/g

function PostPreview({ text }: { readonly text: string }) {
  return text.split(POST_HIGHLIGHT).map((part, index) =>
    part === '@noir_wallet' || part === 'zknoir.com/campaign/christmas' ? (
      <span
        key={`${part}-${index}`}
        className={part === '@noir_wallet' ? 'font-bold text-[#00d18a]' : 'text-[#00d18a]'}
      >
        {part}
      </span>
    ) : (
      part
    )
  )
}

export function ScratchCardsSection({
  session,
  campaign,
  connected,
  actionsOpen,
  unlockBusy,
  scratchBusy,
  refreshBusy,
  refreshCooling,
  onReveal,
  onFullyRevealed,
  onSubmitAll,
  onRefresh,
  onUnlock
}: {
  readonly session: ScratchSession
  readonly campaign: ScratchCampaign | null
  readonly connected: boolean
  readonly actionsOpen: boolean
  readonly unlockBusy: boolean
  readonly scratchBusy: boolean
  readonly refreshBusy: boolean
  readonly refreshCooling: boolean
  readonly onReveal: (code: string) => Promise<boolean>
  readonly onFullyRevealed: (code: string) => void
  readonly onSubmitAll: () => void
  readonly onRefresh: () => void
  readonly onUnlock: () => void
}) {
  const text = postText(campaign)
  const preview = postPreviewText(campaign)
  const showCards = sessionHasCards(session)
  const locked = session.phase === 'locked'
  const unlocked = session.phase === 'unlocked'
  const cards = cardsForDisplay(session)
  const waitingCount = session.phase === 'locked' ? session.total : 0
  const remaining = remainingReadyCodes(session)
  const canScratch = unlocked && actionsOpen && !scratchBusy

  function postToUnlock() {
    if (!actionsOpen || unlockBusy) return
    openXIntent(text)
    onUnlock()
  }

  return (
    <section
      className="mx-auto max-w-[1310px] mt-[70px] px-[10px] max-[1100px]:px-2"
      aria-labelledby="xs-cards-title"
    >
      <div className="px-[30px] flex items-start justify-between gap-4 max-[759px]:flex-col">
        <div>
          <h2 className="text-[30px] font-semibold leading-[1.2]" id="xs-cards-title">
            Your Scratch Cards
          </h2>
          <p className="!mt-2 text-sm font-light leading-[1.5] text-[#d9d9d9] opacity-60">
            Scratch your cards one by one or all at once.
          </p>
        </div>
        {connected ? (
          <div className="flex items-center gap-2">
            {showCards ? (
              <button
                type="button"
                className="inline-flex h-10 cursor-pointer items-center justify-center rounded-[12px] border-0 bg-[#00d18a] px-4 text-sm font-medium text-black disabled:cursor-default disabled:opacity-50"
                disabled={!canScratch || remaining.length === 0}
                onClick={onSubmitAll}
              >
                🎉 Scratch All
              </button>
            ) : null}
            <button
              type="button"
              className="inline-flex size-10 cursor-pointer items-center justify-center rounded-[12px] border border-[#ffffff33] bg-[#ffffff0f] text-[#d9d9d9] disabled:cursor-default disabled:opacity-50"
              aria-label="Refresh scratch cards"
              title={refreshCooling ? 'Available again in one minute' : 'Refresh scratch cards'}
              aria-busy={refreshBusy}
              disabled={refreshBusy || refreshCooling}
              onClick={onRefresh}
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
                className={refreshBusy ? 'animate-spin motion-reduce:animate-none' : undefined}
              >
                <path d="M21 12a9 9 0 1 1-2.6-6.3" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
          </div>
        ) : null}
      </div>

      {showCards ? (
        <>
          <div className="relative mt-[10px] py-[20px] px-[30px]">
            <div
              className={`grid grid-cols-3 gap-4 max-[1100px]:grid-cols-2 max-[759px]:grid-cols-1 ${
                locked ? 'blur-[6px]' : ''
              }`}
            >
              {cards.map(card => (
                <ScratchCard
                  key={card.code}
                  code={card}
                  locked={locked}
                  scratchable={canScratch && card.status === 'READY'}
                  onReveal={() => onReveal(card.code)}
                  onFullyRevealed={() => onFullyRevealed(card.code)}
                />
              ))}
            </div>
            {locked ? (
              <div className="absolute inset-0 grid place-items-center rounded-[12px] bg-[#000000cc] px-4 text-center backdrop-blur-[5.5px]">
                <div>
                  <p className="text-[30px] font-semibold leading-[1.2]">
                    🎁 You have {waitingCount} scratch cards waiting
                  </p>
                  <p className="!mt-2 text-sm font-light leading-[1.5] text-white opacity-60">
                    Locked until you share
                  </p>
                </div>
              </div>
            ) : null}
          </div>

          {locked ? (
            <div className="mt-5 px-[30px]">
              <h3 className="text-[21px] font-semibold leading-[1.5] text-[#ffc300]">
                Post to unlock your scratch cards
              </h3>
              <p className="!mt-2 text-base font-light leading-[1.5] text-[#d9d9d9]">
                Share once to unlock all your scratch cards + 1 bonus card.
              </p>
              <div className="mt-4 flex items-center justify-between gap-4 rounded-[12px] border border-[#ffffff33] bg-black px-6 py-5 max-[759px]:flex-col max-[759px]:items-start">
                <p className="max-w-[578px] text-base font-light leading-[1.5] whitespace-pre-wrap text-[#d9d9d9]">
                  <PostPreview text={preview} />
                </p>
                <div className="flex shrink-0 flex-col items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex h-[52px] w-[144px] cursor-pointer items-center justify-center rounded-[8px] border border-white bg-[#ffffff0f] text-base font-medium text-white disabled:cursor-default disabled:opacity-50"
                    disabled={!actionsOpen || unlockBusy}
                    aria-busy={unlockBusy}
                    onClick={postToUnlock}
                  >
                    {unlockBusy ? 'Unlocking…' : 'Post on X'}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <div className="mt-[30px] h-px w-full bg-white/30" aria-hidden="true" />
      )}
    </section>
  )
}
