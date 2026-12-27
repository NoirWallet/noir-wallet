export type RuntimeSendResponse = (response?: unknown) => void

export type RuntimeHandler = (
  message: any,
  sender: chrome.runtime.MessageSender,
  sendResponse: RuntimeSendResponse
) => boolean

export type RuntimeHandlerMap = Readonly<Record<string, RuntimeHandler>>

export function respondToAction<Result>(
  sendResponse: RuntimeSendResponse,
  action: Promise<Result>,
  fallback: string,
  success: (result: Result) => object = () => ({ success: true })
): true {
  void action
    .then(result => sendResponse(success(result)))
    .catch(error => sendResponse({ error: error instanceof Error ? error.message : fallback }))
  return true
}

export function mergeHandlerMaps(...maps: readonly RuntimeHandlerMap[]): RuntimeHandlerMap {
  const merged: Record<string, RuntimeHandler> = {}
  for (const map of maps) {
    for (const [type, handler] of Object.entries(map)) {
      if (merged[type]) throw new Error(`Duplicate runtime handler: ${type}`)
      merged[type] = handler
    }
  }
  return merged
}

export function dispatchRuntimeHandler(
  handlers: RuntimeHandlerMap,
  message: any,
  sender: chrome.runtime.MessageSender,
  sendResponse: RuntimeSendResponse
): boolean | undefined {
  const type = message.type
  if (typeof type !== 'string') return undefined
  const handler = handlers[type]
  if (!handler) return undefined
  return handler(message, sender, sendResponse)
}
