import './install-build-defines.ts'
import { after } from 'node:test'

const previousChrome = globalThis.chrome
const previousLocation = globalThis.location
const storage = { get: async () => ({}) }
const extensionUrl = 'chrome-extension://test'

globalThis.location ??= { href: `${extensionUrl}/index.html`, pathname: '/index.html' }
globalThis.chrome ??= {
  runtime: { id: 'test', getURL: path => `${extensionUrl}/${path.replace(/^\//, '')}` },
  storage: { local: storage, session: storage, onChanged: { addListener() {} } }
}

after(() => {
  if (previousChrome === undefined) delete globalThis.chrome
  else globalThis.chrome = previousChrome
  if (previousLocation === undefined) delete globalThis.location
  else globalThis.location = previousLocation
})
