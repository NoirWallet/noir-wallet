import { useState, type FormEvent } from 'react'
import type { MessageSigningMode, Network, ZcashClient } from '@noir-wallet/sdk'
import { verifyMessage, type VerifyMessageParams } from '@noir-wallet/zcash-verify'

export interface VerificationForm {
  algorithm: VerifyMessageParams['algorithm']
  network: Network
  message: string
  signature: string
  pubkey: string
  address: string
}

export function MessageVerification({
  form,
  onChange,
  zcash,
  signingMode,
  network
}: {
  form: VerificationForm
  onChange: React.Dispatch<React.SetStateAction<VerificationForm>>
  zcash?: ZcashClient
  signingMode: MessageSigningMode
  network: Network
}) {
  const [busy, setBusy] = useState<'verify' | 'load' | null>(null)
  const [result, setResult] = useState<{
    input: VerificationForm
    valid: boolean
    message: string
  } | null>(null)
  const bonsai = form.algorithm === 'bonsai'

  const loadWalletKey = async () => {
    if (!zcash || bonsai || signingMode === 'bonsai') return
    setBusy('load')
    setResult(null)
    try {
      const identity = await zcash.getPublicKey({ signingMode })
      if (!identity) throw new Error('Public key unavailable')
      const { address, pubkey } = identity
      onChange(current => (current === form ? { ...form, address, pubkey, network } : current))
    } catch (error) {
      setResult({
        input: form,
        valid: false,
        message: error instanceof Error ? error.message : 'Failed to load public key'
      })
    } finally {
      setBusy(null)
    }
  }

  const verify = async (event: FormEvent) => {
    event.preventDefault()
    setBusy('verify')
    setResult(null)
    try {
      const { valid } = await verifyMessage(
        bonsai
          ? { ...form, algorithm: 'bonsai' }
          : { ...form, algorithm: 'ecdsa-secp256k1', pubkey: form.pubkey || undefined }
      )
      setResult({ input: form, valid, message: valid ? 'Signature is valid' : 'Invalid signature' })
    } catch (error) {
      setResult({
        input: form,
        valid: false,
        message: error instanceof Error ? error.message : 'Verification unavailable'
      })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="card card-compact">
      <h2>Verify signature</h2>
      <form onSubmit={verify} className="form-stack">
        <div className="grid-2">
          <label className="form-group">
            <span className="label">Algorithm</span>
            <select
              className="input input-sm"
              value={form.algorithm}
              onChange={event =>
                onChange({
                  ...form,
                  algorithm: event.target.value as VerificationForm['algorithm']
                })
              }
            >
              <option value="ecdsa-secp256k1">ECDSA (secp256k1)</option>
              <option value="bonsai">Bonsai</option>
            </select>
          </label>
          <label className="form-group">
            <span className="label">Network</span>
            <select
              className="input input-sm"
              value={form.network}
              onChange={event => onChange({ ...form, network: event.target.value as Network })}
            >
              <option value="mainnet">Mainnet</option>
              <option value="testnet">Testnet</option>
            </select>
          </label>
        </div>
        <label className="form-group">
          <span className="label">Message</span>
          <textarea
            className="input textarea textarea-sm"
            placeholder="Original message..."
            rows={2}
            value={form.message}
            onChange={event => onChange({ ...form, message: event.target.value })}
            required
          />
        </label>
        <label className="form-group">
          <span className="label">Signature ({bonsai ? 'Base64' : 'hex'})</span>
          <textarea
            className="input textarea textarea-sm"
            rows={2}
            spellCheck={false}
            value={form.signature}
            onChange={event => onChange({ ...form, signature: event.target.value })}
            required
          />
        </label>
        <label className="form-group">
          <span className="label">Public Key (hex{bonsai ? '' : ', optional'})</span>
          <input
            className="input input-sm"
            value={form.pubkey}
            spellCheck={false}
            onChange={event => onChange({ ...form, pubkey: event.target.value })}
            required={bonsai}
          />
        </label>
        <label className="form-group">
          <span className="label">Expected Address</span>
          <input
            className="input input-sm"
            value={form.address}
            spellCheck={false}
            onChange={event => onChange({ ...form, address: event.target.value })}
            required
          />
        </label>
        {zcash && !bonsai && signingMode !== 'bonsai' && (
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={loadWalletKey}
            disabled={!!busy}
          >
            {busy === 'load' ? 'Loading...' : `Load Wallet Pubkey (${signingMode})`}
          </button>
        )}
        <button
          type="submit"
          className="btn btn-primary btn-full"
          disabled={
            !!busy || !form.message || !form.signature || !form.address || (bonsai && !form.pubkey)
          }
        >
          {busy === 'verify' ? 'Verifying...' : 'Verify Signature'}
        </button>
      </form>
      {result?.input === form && (
        <div role="status" className={`message ${result.valid ? 'success' : 'error'}`}>
          {result.message}
        </div>
      )}
    </div>
  )
}
