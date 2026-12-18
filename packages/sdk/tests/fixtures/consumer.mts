import { ZcashAPI, getNoirWallet, isNoirWalletInstalled } from '@noir-wallet/sdk'
import {
  getZcashProvider,
  detectProvider,
  publicKeyToAddress,
  verifyMessageSignature
} from '@noir-wallet/sdk/chains/zcash'
import type * as RootTypes from '@noir-wallet/sdk'
import type * as ZcashTypes from '@noir-wallet/sdk/chains/zcash'

type RootContracts = [
  RootTypes.NoirWalletProvider,
  RootTypes.ProviderConnectInfo,
  RootTypes.ProviderMessage,
  RootTypes.ProviderRpcError,
  RootTypes.ZcashProvider,
  RootTypes.RequestArguments,
  RootTypes.ZcashAddress,
  RootTypes.ZcashAccount,
  RootTypes.ZcashAccountBalance,
  RootTypes.ZcashConnectResult,
  RootTypes.ZcashBalanceResult,
  RootTypes.Balance,
  RootTypes.FundingSource,
  RootTypes.SendTransactionParams,
  RootTypes.FeeTier,
  RootTypes.MaxTransferParams,
  RootTypes.MaxTransferEstimate,
  RootTypes.TransactionReceipt,
  RootTypes.SignMessageOptions,
  RootTypes.SignMessageResult,
  RootTypes.BonsaiSignMessageResult,
  RootTypes.MessageSigningMode,
  RootTypes.SigningMode,
  RootTypes.LendingMcaStatus,
  RootTypes.LendingSigningMode,
  RootTypes.Network,
  RootTypes.VerifyMessageParams,
  RootTypes.VerifyMessageResult
]

type ZcashContracts = [
  ZcashTypes.ZcashProvider,
  ZcashTypes.RequestArguments,
  ZcashTypes.ZcashAddress,
  ZcashTypes.ZcashAccount,
  ZcashTypes.ZcashAccountBalance,
  ZcashTypes.ZcashConnectResult,
  ZcashTypes.ZcashBalanceResult,
  ZcashTypes.Balance,
  ZcashTypes.FundingSource,
  ZcashTypes.SendTransactionParams,
  ZcashTypes.FeeTier,
  ZcashTypes.MaxTransferParams,
  ZcashTypes.MaxTransferEstimate,
  ZcashTypes.TransactionReceipt,
  ZcashTypes.SignMessageOptions,
  ZcashTypes.SignMessageResult,
  ZcashTypes.BonsaiSignMessageResult,
  ZcashTypes.MessageSigningMode,
  ZcashTypes.SigningMode,
  ZcashTypes.LendingMcaStatus,
  ZcashTypes.LendingSigningMode,
  ZcashTypes.Network,
  ZcashTypes.VerifyMessageParams,
  ZcashTypes.VerifyMessageResult
]

declare const provider: ZcashTypes.ZcashProvider
const api: ZcashAPI = new ZcashAPI(provider)
declare const legacyOptions: RootTypes.SignMessageOptions
declare const signingMode: RootTypes.MessageSigningMode
const standard: Promise<RootTypes.SignMessageResult> = api.signMessage('test')
const legacy: Promise<ZcashTypes.SignMessageResult> = api.signMessage('test', legacyOptions)
const bonsai: Promise<RootTypes.BonsaiSignMessageResult> = api.signMessage('test', {
  signingMode: 'bonsai'
})
const dynamic: Promise<RootTypes.SignMessageResult | ZcashTypes.BonsaiSignMessageResult> =
  api.signMessage('test', { signingMode })
type PublicKeyMode = NonNullable<Parameters<typeof api.getPublicKey>[0]>['signingMode']
const transparentOnly: 'bonsai' extends PublicKeyMode ? false : true = true
void [standard, legacy, bonsai, dynamic, transparentOnly, api.getPublicKey(legacyOptions)]
const connect: Promise<RootTypes.ZcashConnectResult> = api.connect()
const legacyAddress: ZcashTypes.ZcashAddress = { transparent: 't', shielded: 'zs' }
const bonsaiAddresses: Array<Promise<string | undefined>> = [
  connect.then(result => result.bonsai),
  api.getAccounts().then(result => result?.accounts[0]?.addresses.bonsai),
  api.getAddresses().then(result => result.bonsai)
]
void [legacyAddress, bonsaiAddresses]
const balance: Promise<ZcashTypes.ZcashBalanceResult> = api.getBalance()
const legacyBalance: RootTypes.Balance = { transparent: '1', shielded: '2' }
const primaryBonsai: Promise<string | undefined> = balance.then(result => result.bonsai)
const accountBonsai: Promise<string | undefined> = api
  .getBalance('wallet:account')
  .then(result => result.accounts[0]?.balance.bonsai)
void [legacyBalance, primaryBonsai, accountBonsai]
const send: Promise<string> = api.sendTransaction({
  to: 't-address',
  amount: '1'
} satisfies ZcashTypes.SendTransactionParams)
const wallet: RootTypes.NoirWalletProvider | null = getNoirWallet()
const installed: boolean = isNoirWalletInstalled()
const rawProvider: ZcashTypes.ZcashProvider | null = getZcashProvider()
const detected: Promise<ZcashTypes.ZcashProvider> = detectProvider()
const address: string = publicKeyToAddress('02' + '00'.repeat(32))
const valid: boolean = verifyMessageSignature({ message: 'x', signature: 'y' }).valid
declare const publicTypes: [RootContracts, ZcashContracts]
void [connect, balance, send, wallet, installed, rawProvider, detected, address, valid]
void publicTypes
