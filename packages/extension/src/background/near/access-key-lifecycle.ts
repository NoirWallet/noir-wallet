let cancelWork: (() => void) | undefined

export function registerNearAccessKeyCancellation(cancel: () => void): void {
  cancelWork = cancel
}

export function cancelNearAccessKeyWork(): void {
  cancelWork?.()
}
