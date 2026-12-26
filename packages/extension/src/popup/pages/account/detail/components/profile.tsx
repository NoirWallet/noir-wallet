import { AccountAvatar } from '@/popup/components/account/AccountAvatar'

export function Profile({ walletId, name }: { walletId: string; name: string }) {
  return (
    <div className="flex flex-col items-center pb-[21px] pt-[11px]">
      <AccountAvatar
        walletId={walletId}
        width={74}
        height={74}
        className="size-[74px] rounded-full object-cover ring-2 ring-wallet-selected"
      />
      <h2 className="mt-[14px] max-w-[300px] truncate text-lg font-normal leading-[23px]">
        {name}
      </h2>
    </div>
  )
}
