export interface CrosschainRequestOptions {
  signal?: AbortSignal
  apiKey?: string
  timeoutMs?: number
  fetch?: typeof fetch
  retry?: { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; jitter?: boolean }
}
