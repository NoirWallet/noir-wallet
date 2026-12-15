import { Icon } from '@iconify/react'
import {
  taskWalletsAmountText,
  taskWalletsWorkbenchUrl,
  type TaskWalletsSummary,
  type TaskWalletsSummaryTask
} from '@/popup/services/task-wallets-presentation'

function Amount({
  value,
  hidden
}: {
  readonly value: Pick<TaskWalletsSummaryTask, 'usd' | 'partial'>
  readonly hidden: boolean
}) {
  const text = taskWalletsAmountText(value, hidden)
  return text === null ? null : (
    <span
      className="tabular-nums"
      title={value.partial ? 'Some holdings have no price yet' : undefined}
    >
      {text}
    </span>
  )
}

/** The live tasks, on every Home tab: they are funded from Shield and belong to no one balance. */
export function TaskWalletsHomeRow({
  summary,
  hidden,
  onOpen
}: {
  readonly summary: TaskWalletsSummary
  readonly hidden: boolean
  readonly onOpen: (workbenchUrl: string | null) => void
}) {
  const only = summary.tasks.length === 1 ? summary.tasks[0] : undefined
  return (
    <div className="shrink-0 px-4 pt-2">
      <button
        type="button"
        data-testid="home-task-wallets"
        onClick={() => onOpen(taskWalletsWorkbenchUrl(summary))}
        className="wallet-interactive flex w-full items-center gap-2 rounded-xl border border-white/10 bg-card px-3 py-2 text-left text-sm hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon icon="lucide:layers" width={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          {only ? only.title : `${summary.liveTasks} tasks`}
          <span className="text-muted">{only ? ` · ${only.status}` : ' in progress'}</span>
        </span>
        <Amount value={summary} hidden={hidden} />
        <Icon icon="lucide:chevron-right" width={16} className="shrink-0 text-muted" />
      </button>
    </div>
  )
}
