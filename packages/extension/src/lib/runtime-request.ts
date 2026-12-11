export interface RuntimeRequest {
  readonly type: string
  readonly action?: string
  readonly chain?: string
}

/** Sends a runtime request and returns the background reply unchanged. */
export function request(message: { readonly type?: string } | object): Promise<any> {
  return chrome.runtime.sendMessage(message)
}
