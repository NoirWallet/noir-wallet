export function installWebLocksStub() {
  const previousLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  let lockTail = Promise.resolve()
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name, operation) => {
        const previous = lockTail
        let release
        lockTail = new Promise(resolve => {
          release = resolve
        })
        await previous
        try {
          return await operation()
        } finally {
          release()
        }
      }
    }
  })
  return () => {
    if (previousLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', previousLocks)
  }
}
