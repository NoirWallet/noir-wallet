export function isMainWalletWithdrawalAccount(input: {
  mainKeyDomainId: string | null | undefined
  keyDomainId: string
  accountIndex: number
}): boolean {
  return input.mainKeyDomainId === input.keyDomainId && input.accountIndex === 0
}
