# Noir Wallet SDK

`@noir-wallet/sdk` gives browser apps typed access to the providers injected by Noir Wallet. Start with [Zcash](#connect-and-read-balances), [EVM](#connect-an-evm-account), or a [multichain session](#multichain-sessions-and-wallet-pages).

[Integration guide](https://docs.zknoir.com/noir-sdk-integration) · [Provider API](https://docs.zknoir.com/developers/provider-api) · [Example dApp](https://github.com/NoirWallet/noir-wallet/tree/main/packages/sdk/example)

## Install

Install [Noir Wallet](https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn) in the browser running your app. Select Mainnet or Testnet Mode in the wallet's Developer Settings. Changing mode locks and reloads the wallet. A dApp cannot change this setting.

```bash
pnpm add @noir-wallet/sdk@2.2.1 --save-exact
```

With npm, use `npm install @noir-wallet/sdk@2.2.1 --save-exact`.

SDK 2.2.0 and later support Quantum-Safe (Bonsai) addresses and balances, Max estimates, transfers, shielding, and message signing with a compatible extension.

## Connect and read balances

Run this setup in the browser. `getNoirWallet()` returns `null` during server-side rendering or when the provider is missing. `getAccounts()` checks for an existing connection without prompting. If it returns `null`, show a **Connect** button and call `connectZcash()` only when clicked.

```ts
import { getNoirWallet } from '@noir-wallet/sdk'

const wallet = getNoirWallet()
if (!wallet) throw new Error('Noir Wallet is unavailable')

const { zcash } = wallet
const existing = await zcash.getAccounts()

function connectZcash() {
  return zcash.connect()
}
```

Both connection methods expose the primary account's `shielded`, `transparent`, and optional `bonsai` addresses at the top level. For multiple accounts, match addresses and balances by `id`, not array position:

```ts
import type { ZcashConnectResult } from '@noir-wallet/sdk'

async function readAccounts(connection: ZcashConnectResult) {
  const balances = await zcash.getBalance()
  return connection.accounts.map(({ id, label, addresses }) => {
    const entry = balances.accounts.find(account => account.id === id)
    return { id, label, addresses, balance: entry?.synced ? entry.balance : null }
  })
}

const accounts = existing ? await readAccounts(existing) : []
```

`getBalance(id)` selects one authorized account for the top-level balance. A locked wallet rejects balance reads. Treat `synced: false` and a missing `bonsai` field as unavailable data, not zero. The Bonsai balance includes pending funds and already counts toward `total`, but not `spendable` or `available`.

On [`accountsChanged`](https://docs.zknoir.com/developers/accounts-and-events), clear stale account data and read the connection again. Remove listeners during cleanup. Call `zcash.disconnect()` to revoke access.

## Send ZEC

Use decimal ZEC strings with at most eight decimal places. The active authorized account sends the transaction, even if you read another account's balance. Call `sendZec` from the user's **Send** action. It returns a transaction ID after approval and broadcast, not confirmation.

```ts
import type { SendTransactionParams } from '@noir-wallet/sdk'

type Payment = Omit<SendTransactionParams, 'amount'>

function quoteMax(payment: Payment) {
  return zcash.getMaxTransfer(payment)
}

function sendZec(payment: Payment, amount: string) {
  return zcash.sendTransaction({ ...payment, amount })
}
```

For **Max**, call `quoteMax({ to, fundingSource: 'shielded' })` and display `maxAmount` and `fee`. Pass the same payment details and the reviewed `maxAmount` to `sendZec`. Recalculate if the recipient, memo, funding source, or fee tier changes. `balance.available` is only an estimate.

| To do this                   | Set these payment fields                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| Pay a shielded recipient     | Set `to` to the recipient address. An optional `memo` can contain up to 512 UTF-8 bytes. |
| Pay a Quantum-Safe recipient | Use the `tu1` or `tutest1` address as `to`. This does not select the funding source.     |
| Spend Quantum-Safe funds     | Use `fundingSource: 'bonsai'` for both Max and send. The wallet uses a fixed fee quote.  |
| Pay a TEX recipient          | Use `fundingSource: 'transparent'`. Other recipients default to shielded funding.        |

Transfers to or from Bonsai do not support memos or hardware wallets. Transparent funding can link the selected UTXOs and is unavailable on Keystone. Never retry a rejected request with a different funding source.

### Shield funds

`zcash.shieldFunds()` moves **all eligible transparent funds** to the active account's own shielded address. To shield all eligible Quantum-Safe funds instead, call `zcash.shieldFunds({ fundingSource: 'bonsai' })`. Both require approval and return a transaction ID. For a specific amount, use `sendTransaction()` with the account's shielded address as `to`.

## Sign a message

Request a signature from a user action. `zcash.signMessage(challenge)` defaults to the current transparent identity (ECDSA). For a separate Quantum-Safe identity, request Bonsai explicitly:

```ts
function signBonsaiChallenge(challenge: string) {
  return zcash.signMessage(challenge, { signingMode: 'bonsai' })
}
```

For login, verify the server's one-time challenge against the expected algorithm, network, and registered address. Do not fall back to ECDSA. The SDK's `verifyMessageSignature()` verifies ECDSA only. See [@noir-wallet/zcash-verify](https://github.com/NoirWallet/noir-wallet/tree/main/packages/zcash-verify) for offline verification of both formats.

## Connect an EVM account

For EVM integrations, discover Noir directly rather than relying on the shared `window.ethereum` slot. Request account access from your Connect button:

```ts
import { detectEvmProvider, getEvmChainId } from '@noir-wallet/sdk'

async function connectEvmWallet() {
  const ethereum = await detectEvmProvider()
  const accounts = await ethereum.request<string[]>({ method: 'eth_requestAccounts' })
  const chainId = await getEvmChainId(ethereum)
  return { ethereum, accounts, chainId }
}
```

Use [`addEvmNetwork()` or `switchEvmChain()`](https://docs.zknoir.com/developers/provider-api#evm-network-requests) to propose a custom EVM chain or switch the site's active EVM chain. Neither opens **Add Networks** or changes global network mode.

## Multichain sessions and wallet pages

Check for `wallet.multichain` before using it. Restore a session with `getSession()` and check the approved accounts and methods in `session.scopes` before calling `invokeMethod()`. If access is missing, request only the scopes your app needs from a user action:

```ts
import type { MultichainProvider } from '@noir-wallet/sdk'

function connectEthereumMainnet(provider: MultichainProvider) {
  return provider.createSession({
    scopes: {
      'eip155:1': { methods: ['eth_accounts'], notifications: ['wallet_sessionChanged'] }
    }
  })
}
```

Refresh on `wallet_sessionChanged` and use `revokeSession()` to disconnect. Explicit EVM reauthorization through `eth_requestAccounts` or `wallet_requestPermissions` clears the session's EVM scopes.

### Open Add Networks

To let the user enable a network such as Zcash on the current unlocked software account, call this from a button after establishing a session. SDK 2.2.1 adds types for `openNetworkManager`. Check the installed provider at runtime because older extensions may not expose it:

```ts
async function openAddNetworks(provider: MultichainProvider) {
  if (!('openNetworkManager' in provider) || typeof provider.openNetworkManager !== 'function') {
    throw new Error('This wallet cannot open Add Networks')
  }
  return provider.openNetworkManager()
}
```

`wallet_openNetworkManager` takes no parameters. A `null` result means the page opened, not that the user enabled a network or granted your site access. Recheck the session when the user returns.

## Other capabilities

| Task                       | API                                                                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read addresses or identity | `zcash.getAddresses()` returns primary addresses. `zcash.getPublicKey()` supports transparent signing modes only.                                                                |
| Check lending identity     | `zcash.checkLendingMcaAccount()` reads MCA and signing-mode status on mainnet.                                                                                                   |
| Export a viewing key       | `zcash.exportViewingKey()` requires approval. The key can reveal past and future shielded activity after disconnect. Never log it.                                               |
| Manage visible tokens      | `multichain.getTokenList()` returns metadata, not balances. Re-read it after the user returns from `openTokenManager()`.                                                         |
| Use other chains           | Check `wallet.bitcoin`, `wallet.solana`, or `wallet.near` before use. NEAR follows the wallet global Mainnet/Testnet Mode. Solana requires Testnet Mode and its Beta capability. |

Handle locked wallets, rejected approvals, and unsupported methods in the calling UI. See [errors and RPC methods](https://docs.zknoir.com/developers/provider-api#errors-and-advanced-usage) and [integration security](https://docs.zknoir.com/developers/security).

## Run the example locally

From the wallet repository root:

```bash
pnpm install --frozen-lockfile
pnpm --filter @noir-wallet/example dev
```

[Beta builds](https://zknoir.com/beta/versions) · [Legacy V1 releases](https://github.com/NoirWallet/noir-wallet-sdk/releases) · [Issues](https://github.com/NoirWallet/noir-wallet/issues) · [Private security reports](https://github.com/NoirWallet/noir-wallet/blob/main/SECURITY.md)

The SDK and its example are licensed under [MIT](./LICENSE). The wallet application is licensed separately under the [Apache License 2.0](https://github.com/NoirWallet/noir-wallet/blob/main/LICENSE).

## Restricted integrations

These features use separate [origin allowlists](https://github.com/NoirWallet/noir-wallet/blob/main/packages/extension/src/core/dapp/first-party-policy.ts) and are available only to designated top-level sites:

- **Automatic connection:** Eligible first-party sites can connect without a Connect prompt. Other sites must request initial access from a user action.
- **Workbench:** The `noir_*` task methods require an approved Workbench or Dashboard origin. Task operations use a separate `noir_connect` authorization. Importing the 2.2.0 types from `@noir-wallet/sdk/chains/multichain` or creating a regular session does not grant access.
