# Noir Wallet

A privacy-focused Zcash and multichain Chrome wallet with a dApp SDK.

## Project Structure

```
noir-wallet/
├── packages/
│   ├── extension/            # Chrome Extension wallet
│   ├── sdk/                  # dApp SDK workspace package
│   │   └── example/          # SDK integration example app
│   ├── web/                  # Website
│   ├── docs/                 # User and developer documentation site
│   ├── rpc-registry/         # Managed RPC registry
│   └── zcash-wallet-wasm/    # Nested Rust/WASM wallet repository
├── docs/                     # Maintainer reference guides
├── package.json
└── pnpm-workspace.yaml
```

The nested Rust/WASM source checkout is maintained separately. Extension builds use the committed
generated packages and do not require that source checkout.

## Documentation

- [Project rules and documentation ownership](./AGENTS.md), including [architecture](./AGENTS.md#architecture)
- [Wallet user guide](./packages/docs/content/docs/wallet-guide/index.mdx)
- [SDK integration guide](./packages/docs/content/docs/noir-sdk-integration.mdx) and [provider API](./packages/docs/content/docs/developers/provider-api.mdx)
- [Multichain product and architecture index](./docs/mutil-chain/README.md) and [extension module boundaries](./docs/mutil-chain/architecture/extension-boundaries.md)
- [Error messages](./docs/error-messages.md)
- [Release operations](./docs/release-workflow.md) and [developer release history](./CHANGELOG.md)

The documentation site's source is `packages/docs/content/docs/`. The top-level `docs/` directory contains English maintenance references.

## Features

- **Privacy-First**: Zero-knowledge proofs for private transactions with shielded addresses
- **Private Broadcast**: Optional ZeroIndexer broadcasting with managed or custom nodes, independent of the synchronization RPC
- **Worker-Based WASM**: Offscreen worker architecture for non-blocking cryptographic operations
- **Multichain Accounts**: Zcash, EVM, and NEAR networks follow the wallet's global Mainnet/Testnet Mode; deferred chains remain feature-gated
- **dApp Integration**: TypeScript SDK for seamless wallet connection and transaction signing
- **Optimistic UI**: Instant interface response with background computation for better UX

## Supported networks

- Zcash (transparent + shielded: Sapling, Orchard, Ironwood)
- BNB Chain: BNB Smart Chain (BSC) Mainnet, chain ID 56 / Testnet, chain ID 97
- Ethereum, Base, Arbitrum and custom EVM networks
- NEAR

## Security

- **SlowMist (Dec 2026):** [Wallet SDK audit: Zcash and Multichain WASM](https://github.com/slowmist/Knowledge-Base/blob/master/open-report-V2/blockchain-application/Noir%20Wallet%20WASM%20Wallet%20SDK%20-%20SlowMist%20Audit%20Report.pdf)
- **BlockSec (Dec 2026):** [Token Wrap audit: NEAR factory and pool contracts](https://github.com/blocksecteam/audit-reports/blob/main/rust/blocksec_noir_wallet_token_wrap_signed_20261210.pdf)
- **BlockSec (Jun 2026):** [Zcash Wallet WASM audit](https://github.com/blocksecteam/audit-reports/blob/main/rust/blocksec_noirwallet_zcash_wallet_wasm_signed_20260609.pdf)
- Bug bounty: [hackenproof.com/programs/noirwallet](https://hackenproof.com/programs/noirwallet)

## Quick Start

Run commands from the repository root with Node.js 22 and the pnpm version in `package.json`.

### Install Dependencies

```bash
pnpm install
```

The SDK and its example are included in the clone. `packages/zcash-wallet-wasm/` is a separate source checkout, excluded from the workspace. Ordinary extension builds use the complete committed WASM packages and do not require that checkout. Intentional upgrades follow the [WASM package update procedure](docs/release-workflow.md#wasm-package-updates).

### Development

For Swap and Confidential Funding development, copy `.env.example` to
`packages/extension/.env.local` and set `RHEA_SWAP_ACCESS_TOKEN` and `RHEA_SEND_ACCESS_TOKEN`
to their respective development tokens. Keep this local file out of Git. Release builds use process environment variables
instead; see the [release runbook](docs/release-workflow.md).

Start the development servers with hot reload:

```bash
# Start extension + website + SDK example together (recommended)
pnpm dev

# Extension only
pnpm dev:extension

# Website only
pnpm dev:web

# Example app only (SDK showcase)
pnpm dev:example

# SDK development (watch mode)
pnpm --filter @noir-wallet/sdk dev

# Documentation site
pnpm dev:docs
```

**Note**:

- After starting `pnpm dev:extension`, load `packages/extension/dist-dev/` in `chrome://extensions` with Developer Mode enabled. Generated build and test output is excluded from HMR so verification builds do not reload the development extension.
- EVM History uses the deployed proxy by default. Set `EVM_HISTORY_API_ORIGIN` only to use another proxy; configuration details are in the [release runbook](docs/release-workflow.md#verification-and-build).
- Default local entrypoints match production routes:
  - `http://localhost:5001`
  - `http://localhost:5001/beta`
- The SDK example defaults to `http://localhost:5002/example/` so it can be tested with the extension injection flow intact
- The extension dev server selects a free port; the website and SDK example use the next available port when their default is occupied. Use the URL printed in that terminal and load each worktree's own extension build when debugging multiple versions.

### Build

```bash
# Build all packages
pnpm build

# Build specific packages
pnpm build:extension
pnpm build:extension:testnet
pnpm --filter @noir-wallet/sdk build
pnpm build:web
pnpm build:docs
```

### Type Checking and Tests

Build the SDK before checking the whole workspace so its example can resolve the generated declarations.

```bash
pnpm --filter @noir-wallet/sdk build
pnpm type-check
pnpm lint:eslint packages/extension/src
pnpm lint:architecture
pnpm knip --workspace @noir-wallet/extension
pnpm test
pnpm --filter @noir-wallet/sdk test
pnpm --filter @noir-wallet/example type-check
pnpm --filter @noir-wallet/example build
pnpm test e2e extension
```

Extension type checking covers both application code and the Vite/manifest configuration; extension builds run the same checks.

`pnpm test` runs the wallet's offline behavior tests; `pnpm test --help` lists the browser, live, and RC subcommands. The SDK's native tests run separately with `pnpm --filter @noir-wallet/sdk test`. See [contributor verification](./CONTRIBUTING.md#verification) for suite organization, commands, and output boundaries.

### Load Extension in Chrome

1. Build the extension: `pnpm build:extension`
2. Open `chrome://extensions`
3. Enable "Developer mode"
4. Click "Load unpacked"
5. Select `packages/extension/dist` directory

### Debugging the Extension

Inspect the popup from its window and the Background service worker from `chrome://extensions`. History-proxy and token-discovery requests originate in Background, so inspect that worker's Network panel. Inspect the offscreen Worker host at `chrome-extension://<extension-id>/src/offscreen/index.html`; Worker logs are forwarded to the Background console.

## Example Application

The SDK workspace package includes an example application:

```bash
# Start example app
pnpm --filter @noir-wallet/example dev

# Build example app
pnpm --filter @noir-wallet/example build
```

The example runs at http://localhost:5002/example/ and demonstrates:

- Wallet connection and detection
- Account and balance queries
- Transaction sending
- Message signing
- Event listeners (accountsChanged, chainChanged)

**Requirements**: Noir Wallet extension must be installed and loaded in Chrome.
The current V2 extension supports the optional `fundingSource` parameter for SDK Max estimates and sends. See the [provider API](./packages/docs/content/docs/developers/provider-api.mdx) for account and hardware limitations.

## SDK Usage

- [SDK integration guide](./packages/docs/content/docs/noir-sdk-integration.mdx): installation, provider detection, account access, and examples.
- [Provider API](./packages/docs/content/docs/developers/provider-api.mdx): methods, request and response types, and limitations.
- [SDK package README](./packages/sdk/README.md): package installation and quick start.

## RPC Registry Service

`packages/rpc-registry/` is a Cloudflare Worker serving `GET /v1/rpc-endpoints`; add `?scope=multichain` for the full registry. `GET /v1/zero-indexer-endpoints` serves independent Mainnet and Testnet broadcast-node lists maintained in [zero-indexer-registry.ts](./packages/rpc-registry/src/zero-indexer-registry.ts). `GET /v1/dapps` serves a versioned DApp directory with `id`, `name`, `category`, `url`, and `iconUrl` for each entry; directory inclusion does not grant wallet connection permission. The extension uses cached or bundled ZeroIndexer nodes when that API is unavailable. Its scheduled monitor checks ordinary RPC availability and sends Slack notifications; ZeroIndexer nodes are excluded from that monitor. The domain, schedule, and Durable Object migration are defined in [wrangler.json](./packages/rpc-registry/wrangler.json).

From the repository root, verify the service without deploying or sending notifications:

```bash
pnpm --filter @noir-wallet/rpc-registry verify # Type checking, core tests, and build dry run
pnpm --filter @noir-wallet/rpc-registry dev   # Local API at http://localhost:8787
```

Set `SLACK_WEBHOOK_URL` as a Worker secret for notifications. To mention members only on recurring outage reminders, set the optional `SLACK_REMINDER_USER_IDS` Worker secret to a comma-separated list of Slack member IDs. Local scheduled runs also probe external RPCs and can send notifications when the webhook is configured. Failed deliveries remain pending and are retried on a later scheduled run.

The monitor automatically removes a managed Zcash RPC endpoint after three consecutive failed rounds for the same check. It keeps probing the endpoint and restores it after two clean rounds and two clean results for each check that triggered removal. The first configured endpoint on each network always stays published. If the service cannot read monitoring state, it serves the configured list for that request.

## Release

See the [CI/CD and release runbook](./docs/release-workflow.md) for PR development previews,
manual Beta builds from the trusted `main` workflow, production promotion, and Chrome Web Store submission.

## License

Noir Wallet source code is licensed under the [Apache License 2.0](./LICENSE), which permits commercial use subject to its terms. Extension ZIPs include the license.

The SDK under `packages/sdk/`, including its example, is licensed under [MIT](./packages/sdk/LICENSE). The bundled Zcash WASM package is subject to its [Apache License 2.0](./packages/extension/src/lib/wasm-pkg/LICENSE.md) and applicable third-party terms. Other separately licensed components are governed by their own terms. Extension ZIPs include the [SIL Open Font License notices](./packages/extension/public/fonts/) for Jost and DM Mono, plus original licenses and any supplied notices for Ledger SDKs and their signing libraries under `licenses/`.
