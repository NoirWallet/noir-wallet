# Extension module boundaries

`packages/extension/src/services` is the extension's only business service layer (BFF). A service coordinates an operation; Core defines the rules that make it valid. Popup and Background run that code in different trust contexts. Importing a service does not grant permission to sign, broadcast, or access credentials.

```mermaid
flowchart TB
    Popup[Popup: UI and interaction] --> Services[Services: business workflows]
    Background[Background: trusted execution and recovery] --> Services
    Popup --> Core[Core: rules and contracts]
    Background --> Core
    Services --> Core
    Services --> Infrastructure[Infrastructure: I/O adapters]
    Services --> Store[Store: state and projections]
    Infrastructure --> Core
    Store --> Core
    Core --> Lib[Lib: general utilities]
```

Arrows show the main import directions, not message flow. Runtime entry points can wire adapters and subscribe to local state. Popup and Background communicate through the existing extension protocol, never by importing one another, even for types.

## Choosing an owner

| Change                                                                                        | Owner               | Keep out                                                               |
| --------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------- |
| Page layout, navigation, field state, subscriptions and cleanup                               | `popup`             | Provider requests, reusable validation, transaction plans              |
| Message dispatch, permission checks, account binding, signing, broadcast, alarms and recovery | `background`        | Provider codecs, reusable quote construction, forwarding-only wrappers |
| Quote routing, provider APIs, request construction, polling policy and aggregation            | `services/<domain>` | React, runtime implementation imports, credentials                     |
| Amounts, fees, deadlines, asset identity, review binding and shared contracts                 | `core/<domain>`     | Network or storage access, UI, live runtime state                      |
| RPC, persistence, hardware and Worker transports                                              | `infrastructure`    | Business orchestration and service calls                               |
| Cached state, subscriptions and read projections                                              | `store`             | Background singletons, service calls and scheduling                    |
| Reusable primitives without a business owner                                                  | `lib`               | Domain workflows and runtime dependencies                              |

Keep shared contracts with their domain. Use `types` and `ports` for shared shapes and interfaces, not to re-export a runtime implementation. Do not create a `services` directory anywhere under `core`, `popup`, or `background`.

### Chain adapters

Use the [family contracts](../../../packages/extension/src/core/chains/chain-adapter.ts) to define capabilities for Bitcoin, EVM, NEAR, Solana and Zcash. Registration does not enable a chain or authorize an operation. Resolve the network, product flags, account, execution mode and device capabilities before use. Keep the following entry points separate so a page that estimates fees never loads a signer:

- [Address adapters](../../../packages/extension/src/core/chains/address-adapter.ts) select and validate addresses. [Account adapters](../../../packages/extension/src/infrastructure/chains/chain-adapters.ts) register balance readers and supported history, rotation and resync operations.
- [Transfer adapters](../../../packages/extension/src/services/chains/transfer-adapters.ts) expose `estimateFee`, `buildTransaction` and `sendTransaction`. Pass the complete reviewed transfer to submission so its transaction ID and payload fingerprint travel together. Zcash uses an account-scoped request and keeps proving, signing and submission in the existing trusted flow.
- [Signing contracts](../../../packages/extension/src/core/chains/signing-adapter.ts) distinguish `signMessage`, EVM `signTypedData`, Bitcoin `signPsbt` and standalone NEAR or Solana `signTransaction`. Background supplies authorization, approval and signer access. A message signature never authorizes a transfer.
- [Network adapters](../../../packages/extension/src/core/chains/transaction-network-adapter.ts) keep broadcast and status handling chain-specific. Preserve expected-hash checks for reviewed transfers, provider confirmation options and recovery semantics. Zcash exposes status lookup here, not a second broadcast path.

### Example: changing a funded transfer

1. In `core`, define the amount, fee and reviewed-payload checks once. Reuse them during review and before submission.
2. In `services`, assemble the estimate and funding plan. Keep domain-specific clients with their domain, such as `services/gas-station/api`. Put provider clients shared across domains in `services/clients`; they must not import other service domains. Compose Swap and Shield in `services/workflows` instead of making them import each other or their caller.
3. In `popup`, render the plan and capture approval. Read existing local projections immediately. Do not wait for network or WASM initialization to display them.
4. In `background`, recheck the active network, wallet, account, permission and reviewed payload. Bind the task to the original intent and idempotency key. Persist the information needed to resume before continuing. Never repeat a broadcast to recover a missing status report.
5. Keep credential operations behind the Worker and keyring interfaces. Background owns balance and sync cache writes. Pages may persist changed portfolio projections for existing accounts under the shared lock. See [state and security](../../../AGENTS.md#state-persistence-and-security) and [transaction recovery](transaction-lifecycle.md).

## Enforced boundaries

The [shared policy](../../../scripts/lib/extension-boundaries.mjs) defines forbidden layer dependencies. Both direct and indirect references count, including type imports and re-exports. For example, `services -> config -> background` is invalid even if the middle module exports only types. Move the contract to Core or pass a narrow capability into the service from the trusted runtime.

Popup must not reach transaction signers, transfer orchestrators or transaction network adapters through shared modules. For reviewed transfers, import the transfer adapters instead of raw wallet clients. Direct imports of client types and error classes are allowed.

Additional direct checks apply at the importing file:

- Keep React and JSX out of Core, Services and Infrastructure. Keep browser globals and the network execution entry point out of Core. Pure error classification from `@/lib/fetch/errors` is allowed.
- Popup uses the public entries `@/services/market`, `@/services/balance`, `@/store/price` and `@/store/balance`, not internal files or explicit `/index` paths. Use domain services instead of importing the raw fetch or Noir API client.
- Prefer literal module paths. Static strings, constant aliases, template strings and TypeScript assertions are checked. Use an explicit map of literal loaders for runtime selection. Unresolved dynamic loaders and wildcard `import.meta.glob` patterns are rejected.
- Preserve the [network, hardware, signing and migration restrictions](../../../eslint.config.mjs). Do not route an import through a barrel to avoid a rule.

Run from the repository root:

```sh
pnpm lint:eslint packages/extension/src
pnpm lint:architecture
node --test tests/extension-boundaries.test.mjs
```

ESLint reports the importing file. The graph check resolves local imports and reports a path to a forbidden dependency. Fix the first misplaced responsibility on that path. When changing a boundary, exercise both a rejected import and a legitimate caller in the [policy tests](../../../tests/extension-boundaries.test.mjs).

[Extension CI](../../../.github/workflows/extension-ci.yml) runs these checks even when a preview is reusable. See the [release runbook](../../release-workflow.md#verification-and-build) for branch and preview conditions.

## Review checklist

- Trace one operation from UI to trusted execution and back. Is each rule owned once? Remove stale implementations, redundant forwarding and business logic hidden in hooks or utilities.
- Check failure and retry behavior, not just imports. Verify fee changes invalidate stale approval, account or network changes cannot reuse it, and a late observation cannot undo a terminal state.
- Check that concurrent work is scoped correctly and that subscriptions, timers and pending requests are released. Verify the original credential, storage, message and public SDK contracts remain compatible.
- Follow [contributor verification](../../../CONTRIBUTING.md#verification). Use a real isolated MV3 extension for changes to browser lifetimes, permissions or storage. Report the tested revision, affected flows, findings and retest evidence, plus any hardware or live-service checks not performed.
