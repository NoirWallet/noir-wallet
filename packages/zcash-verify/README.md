# @noir-wallet/zcash-verify

Verify Noir Wallet Zcash messages offline in Node.js or a browser. No wallet, RPC endpoint or CDN is required.

It is not on npm yet. Build the package in a checkout of the [wallet repository](https://github.com/NoirWallet/noir-wallet):

```sh
pnpm install --frozen-lockfile
pnpm --filter @noir-wallet/zcash-verify pack
```

Then add the tarball to your application with `npm install <path-to-tarball>`.

```ts
import { verifyMessage } from '@noir-wallet/zcash-verify'

const { valid } = await verifyMessage({
  algorithm: 'bonsai',
  network: 'mainnet',
  address: expectedAddress,
  message: challenge,
  pubkey: signed.pubkey,
  signature: signed.signature
})
```

For login, verify on the server with the expected algorithm, network (`mainnet` or `testnet`), address and exact, single-use challenge. Do not trust client-supplied identity or verification results.

- `bonsai`: single-key Quantum-Safe address, 40-byte hex public key and 7,812-byte standard Base64 signature. The verifier loads its bundled WASM on first use.
- `ecdsa-secp256k1`: transparent address and 65-byte hex signature. The recovered public key must also match `pubkey` if supplied (65-byte uncompressed hex).

Malformed inputs and mismatches resolve to `{ valid: false }`. A WASM loading or execution failure rejects the promise. CommonJS consumers can use `require('@noir-wallet/zcash-verify')`.

## Updating the verifier

Run `make build-verify-wasm` in the separate `packages/zcash-wallet-wasm` checkout. From this package run `pnpm sync:wasm`, review `wasm/wasm-integrity.json`, then run `pnpm test`. The manifest records the checkout at import, including uncommitted file hashes, not proof of a reproducible build. Normal builds check the vendored files without requiring Rust.
