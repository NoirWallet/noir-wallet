export function GasStationReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-4 border-b border-border/60 py-4">
      <dt className="shrink-0 text-sm font-medium leading-[18px] text-muted">{label}</dt>
      <dd className="min-w-0 break-all text-right text-sm font-medium leading-[18px] text-white">
        {value}
      </dd>
    </div>
  )
}
