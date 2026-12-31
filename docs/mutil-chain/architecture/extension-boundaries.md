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

Keep shared contracts, including repository interfaces, in their owning `core/<domain>` rather than a top-level `ports` directory. Keep UI-only helpers in `popup` and reserve `lib` for runtime-independent utilities. Do not create a `services` directory anywhere under `core`, `popup`, or `background`.

### Chain adapters

Define public types in [Core contracts](../../../packages/extension/src/core/chains/contracts/). Use [defineChainCapabilities](../../../packages/extension/src/core/chains/registry/operations.ts) in the layer that owns each operation. Tables are keyed by product family, not by chain namespace. Register product, address, [transaction evidence](../../../packages/extension/src/core/chains/registry/transactions.ts) and read capabilities for every adapter family. Validate transaction hashes there and opt in to manual broadcast retry only when supported. A custom RPC protocol requires an attestation adapter. Multichain Send requires transfer and runtime bindings. Omit unsupported roles instead of supplying placeholders. Registration neither enables a chain nor authorizes an operation. Resolve the network, release flags, [account and key source](../../../packages/extension/src/core/chains/registry/account.ts), execution mode and device capabilities before use. Never aggregate trusted and public tables into a shared registry instance.

- [Address adapters](../../../packages/extension/src/core/chains/registry/addresses.ts) select and validate public or private addresses. Derivation stays in the keyring. [Readers](../../../packages/extension/src/infrastructure/chains/readers.ts) bind balances and supplemental history. A cache policy is not a reader: a factory must return a working source for that network. Zcash projects local history separately. [Account commands](../../../packages/extension/src/background/chains/zcash/account-commands.ts) authorize rotation and schedule resync in Background.
- Use [Services](../../../packages/extension/src/services/chains/index.ts) from Popup and workflows. `getChainAdapter({ chainId, account })` uses a catalog snapshot; `await getChainAdapter({ chainId, walletId, accountId })` resolves it. Read `address`, `balance`, `activity` and `network` there. For direct Send, use `transaction` or `requireAccountTransfer` when mandatory. It provides `estimateFee`, `estimateMax`, `buildTransaction` and `sendTransaction`. Pass `mode: 'private'` for private execution. NEAR Incognito uses `intentTransaction` for its quoted deposit and cannot fall back to direct Send. Submit the complete review with the original account and execution mode. Zcash retains its account-scoped payment and trusted proving flow. `getChainAdapter(family)` exposes protocol operations such as fee previews, cancellation and broadcast recovery, not `buildTransaction` or `sendTransaction`.
- Only [Background](../../../packages/extension/src/background/chains/index.ts) binds `getTrustedChainAdapter` to a trusted scope for signing, approval, submission recovery or monitoring. [Core signing contracts](../../../packages/extension/src/core/chains/contracts/signing.ts) distinguish `signMessage` from standalone NEAR or Solana `signTransaction`. The trusted [EVM](../../../packages/extension/src/background/dapp/evm/evm-dapp-signing.ts) and [Bitcoin](../../../packages/extension/src/background/dapp/bitcoin/bitcoin-dapp-signing.ts) adapters also define `signTypedData` and `signPsbt`, respectively. A message signature never authorizes a transfer.
- [Network contracts](../../../packages/extension/src/core/chains/contracts/network.ts) keep broadcast and status handling chain-specific. Preserve expected-hash checks for reviewed transfers, provider confirmation options and recovery semantics. Zcash exposes status lookup here, not a second broadcast path.

### Adding a chain family

Register an existing family's new network in its catalog. Add a family only when its address, transaction or execution model needs a distinct implementation. The diagram shows execution paths, not permission grants. The dashed arrow is an extension message, not a module import.

```mermaid
flowchart TB
    Policy[Family policy and product definitions] --> Registry[Core: contracts and registration rules]
    Registry --> Scope[Network, account, key source and operation]
    Scope --> Reads[Infrastructure: balance and history readers]
    Scope --> Form[Popup: registered Send form or Swap interaction]
    Form --> Workflow[Services: shared transfer, fee, Max and review]
    Workflow -. reviewed request .-> Runtime[Background: validate and bind approval]
    Scope --> Runtime
    Runtime --> Sign[Keyring, Worker or hardware signer]
    Sign --> Submit[Trusted submission and persistence]
    Submit --> Monitor[Background: monitor, restart and recovery]
    Monitor --> Reads
    Reads --> View[Account-scoped projections]
```

1. **Set product policy.** Add a [family policy](../../../packages/extension/src/config/multichain-feature-flags.ts) and register its networks and assets together in [product definitions](../../../packages/extension/src/core/chains/registry/product-chain-definitions.ts). Decide default release, legacy visibility, management, balance domains and Send separately. For shared namespaces such as `bip122`, register [exact chain IDs](../../../packages/extension/src/core/chains/registry/chain-ids.ts). Set `rpcProtocol` to `null` unless the family supports [custom RPC attestation](../../../packages/extension/src/services/account/rpc-adapters.ts).
2. **Bind public identities.** Single-scheme additional receive targets use the preferred address and the registered address validator. Register a [receive decoder](../../../packages/extension/src/core/chains/receive-targets.ts) for multiple schemes or extra metadata. Add a path template and software derivation only for derivable families. Bind balance readers, token discovery, history sources and cache ownership. Only advertise rotation or resync with a bound implementation. A readable account does not imply a signer. Keep device support explicit in the [vendor profile](../../../packages/extension/src/core/keyring/domain/hardware-capabilities.ts) and [trusted binding](../../../packages/extension/src/background/hardware/registry.ts).
3. **Enable operations individually.** Implement the typed transfer and signing contracts above. For ordinary Send, provide `standardSend` on the transfer adapter and [register the shared form](../../../packages/extension/src/popup/components/transaction/network-send-forms.ts) with `standardSendForm` and `useStandardSend`. For supported Swap deposits, opt in with `quoteDeposit` and [register the reviewed transfer](../../../packages/extension/src/services/chains/quote-transfers.ts); keep provider bindings, refunds and fee rules explicit. A missing route must not fall through to another family. Reject discarded estimates, and require a fresh review when the payload changes. Do not infer Swap, Shield, Gas Station or public provider support from Send.
4. **Wire trusted execution.** Use [registerTransferHandlers](../../../packages/extension/src/background/messaging/handlers/transfers/operation.ts) for the standard transfer lifecycle. The prepare message accepts only `intent` unless additional fields are explicitly registered. Register handlers, account and dApp bindings, cancellation, monitor phase and pending work in the [Background runtime](../../../packages/extension/src/background/bootstrap/chain-runtime.ts). Validate the origin, account, network, approval and payload again at execution. Disabling new operations must not orphan a signed transaction. A new message schema or signing format needs its own protocol review; an existing lifecycle does not need another family switch.
5. **Verify both release states.** Exercise disabled and enabled builds, wrong accounts and networks, unsupported devices, cancellation, a changed fee and restart after signing. Verify that unsupported operations never reach a signer. Run the checks below and a real isolated extension for lifecycle changes. A successful read or a software-wallet test is not hardware acceptance.

### Example: changing a funded transfer

1. In `core`, define the amount, fee and reviewed-payload checks once. Reuse them during review and before submission.
2. In `services`, assemble the estimate and funding plan. Keep domain-specific clients with their domain, such as `services/gas-station/api`. Put provider clients shared across domains in `services/clients`; they must not import other service domains. Compose Swap and Shield in `services/workflows` instead of making them import each other or their caller. Keep `services/chains` independent of Swap, Shield and Workflows, including indirect and type-only imports.
3. In `popup`, render the plan and capture approval. Read existing local projections immediately. Do not wait for network or WASM initialization to display them.
4. In `background`, recheck the active network, wallet, account, permission and reviewed payload. Bind the task to the original intent and idempotency key. Persist the information needed to resume before continuing. Never repeat a broadcast to recover a missing status report.
5. Keep credential operations behind the Worker and keyring interfaces. Background owns balance and sync cache writes. Pages may persist changed portfolio projections for existing accounts under the shared lock. See [state and security](../../../AGENTS.md#state-persistence-and-security) and [transaction recovery](transaction-lifecycle.md).

## Enforced boundaries

The [shared ESLint policy](../../../scripts/lib/extension-boundaries.mjs) keeps contracts type-only, rejects retired adapter entry points and checks registration ownership: Core owns product and address, Infrastructure owns read, Services owns RPC selection and transfer, and Background owns signing and runtime. It rejects literal family comparisons in designated generic flows. Identity comparisons, protocol discriminants and chain-specific validation still need review; the static checks do not prove business correctness.

The [shared policy](../../../scripts/lib/extension-boundaries.mjs) defines forbidden layer dependencies. Both direct and indirect references count, including type imports and re-exports. For example, `services -> config -> background` is invalid even if the middle module exports only types. Move the contract to Core or pass a narrow capability into the service from the trusted runtime.

Popup must not reach transaction signers, transfer orchestrators or transaction network adapters through shared modules. For reviewed transfers, use the account-bound public entry in `@/services/chains`. Quote preparation and client injection are internal to Chains and Swap. Direct imports of client types and error classes are allowed.

Additional direct checks apply at the importing file:

- Keep React and JSX out of Core, Services and Infrastructure. Keep browser globals and the network execution entry point out of Core. Pure error classification from `@/lib/fetch/errors` is allowed.
- Keep page focus, DOM queries and window actions in Popup. Schedule periodic refreshes in the owning runtime, not in Store.
- Popup uses the public entries `@/services/market`, `@/services/balance`, `@/store/price` and `@/store/balance`, not internal files or explicit `/index` paths. Use domain services instead of importing the raw fetch or Noir API client.
- Prefer literal module paths. Static strings, constant aliases, template strings and TypeScript assertions are checked. Use an explicit map of literal loaders for runtime selection. Unresolved dynamic loaders and wildcard `import.meta.glob` patterns are rejected.
- Preserve the [network, hardware, signing and migration restrictions](../../../eslint.config.mjs). Do not route an import through a barrel to avoid a rule.

Run from the repository root:

```sh
pnpm lint:eslint packages/extension/src
pnpm lint:architecture
node --test tests/architecture/*.test.mjs
```

ESLint reports the importing file. The graph check resolves local imports and reports a path to a forbidden dependency. Fix the first misplaced responsibility on that path. When changing a boundary, exercise both a rejected import and a legitimate caller in the [policy tests](../../../tests/architecture/extension-boundaries.test.mjs).

[Extension CI](../../../.github/workflows/extension-ci.yml) runs these checks even when a preview is reusable. See the [release runbook](../../release-workflow.md#verification-and-build) for branch and preview conditions.

## Review checklist

- Trace one operation from UI to trusted execution and back. Is each rule owned once? Remove stale implementations, redundant forwarding and business logic hidden in hooks or utilities.
- Check failure and retry behavior, not just imports. Verify fee changes invalidate stale approval, account or network changes cannot reuse it, and a late observation cannot undo a terminal state.
- Check that concurrent work is scoped correctly and that subscriptions, timers and pending requests are released. Verify the original credential, storage, message and public SDK contracts remain compatible.
- Follow [contributor verification](../../../CONTRIBUTING.md#verification). Use a real isolated MV3 extension for changes to browser lifetimes, permissions or storage. Report the tested revision, affected flows, findings and retest evidence, plus any hardware or live-service checks not performed.
