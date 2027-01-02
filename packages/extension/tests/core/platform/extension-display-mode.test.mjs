import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import {
  applyExtensionDisplayMode,
  enqueueExtensionDisplayModeUpdate,
  persistSidePanelMode,
  readPersistedSidePanelMode,
  readSidePanelMode
} from '../../../src/background/settings/extension-display-mode.ts'
import {
  isSidePanelPromptSender,
  openExtensionPrompt
} from '../../../src/background/surface/extension-prompt-surface.ts'
import {
  isSidePanelSurface,
  readStoredExtensionDisplayMode
} from '../../../src/lib/extension-display-mode.ts'
import { launchHardwareSignSurface } from '../../../src/lib/hardware/sign-launcher.ts'

test.describe('extension display mode', () => {
  let originalChrome

  test.beforeEach(() => {
    originalChrome = globalThis.chrome
  })

  test.afterEach(() => {
    globalThis.chrome = originalChrome
  })

  test('reads the side panel preference from persisted settings', () => {
    expect(isSidePanelSurface('?surface=side-panel')).toBe(true)
    expect(isSidePanelSurface('?surface=popup')).toBe(false)
    expect(readStoredExtensionDisplayMode({ sidePanelMode: true })).toBe(true)
    expect(readStoredExtensionDisplayMode({ sidePanelMode: false })).toBe(false)
    expect(readStoredExtensionDisplayMode({ sidePanelMode: 'true' })).toBeNull()
    expect(
      readSidePanelMode(
        JSON.stringify({ state: { autoLockMs: 300000, sidePanelMode: true }, version: 0 })
      )
    ).toBe(true)
    expect(readSidePanelMode(JSON.stringify({ state: {}, version: 0 }))).toBe(true)
    expect(readSidePanelMode('{invalid')).toBe(true)
  })

  test('does not let a manifest popup override side panel action clicks', () => {
    const manifestSource = readFileSync(
      new URL('../../../manifest.config.ts', import.meta.url),
      'utf8'
    )
    expect(manifestSource).not.toContain('default_popup')
  })

  test('serializes startup restoration and a later user update', async () => {
    const order = []
    let releaseStartup
    const startupGate = new Promise(resolve => {
      releaseStartup = resolve
    })

    const startup = enqueueExtensionDisplayModeUpdate(async () => {
      order.push('startup:start')
      await startupGate
      order.push('startup:end')
    })
    const userUpdate = enqueueExtensionDisplayModeUpdate(async () => {
      order.push('user:update')
    })

    await Promise.resolve()
    expect(order).toEqual(['startup:start'])
    releaseStartup()
    await Promise.all([startup, userUpdate])
    expect(order).toEqual(['startup:start', 'startup:end', 'user:update'])
  })

  test('configures the toolbar action for side panel mode', async () => {
    const calls = []
    globalThis.chrome = {
      action: {
        setPopup: async options => calls.push(['popup', options])
      },
      sidePanel: {
        setOptions: async options => calls.push(['options', options]),
        setPanelBehavior: async options => calls.push(['behavior', options])
      }
    }

    await applyExtensionDisplayMode(true)

    expect(calls).toEqual([
      ['options', { path: 'index.html?surface=side-panel', enabled: true }],
      ['behavior', { openPanelOnActionClick: true }],
      ['popup', { popup: '' }]
    ])
  })

  test('persists the display mode independently from wallet settings', async () => {
    let writtenValue
    globalThis.chrome = {
      storage: {
        local: {
          set: async value => {
            writtenValue = value
          }
        }
      }
    }

    await persistSidePanelMode(true)

    expect(writtenValue).toEqual({
      extension_display_mode: { sidePanelMode: true }
    })
  })

  test('migrates the display mode from the first beta wallet settings', async () => {
    let writtenValue
    globalThis.chrome = {
      storage: {
        local: {
          get: async () => ({
            wallet_settings: JSON.stringify({
              state: { autoLockMs: 300000, sidePanelMode: true },
              version: 0
            })
          }),
          set: async value => {
            writtenValue = value
          }
        }
      }
    }

    await expect(readPersistedSidePanelMode()).resolves.toBe(true)
    expect(writtenValue).toEqual({
      extension_display_mode: { sidePanelMode: true }
    })
  })

  test('restores popup mode before disabling the side panel', async () => {
    const calls = []
    globalThis.chrome = {
      action: {
        setPopup: async options => calls.push(['popup', options]),
        openPopup: async options => calls.push(['openPopup', options])
      },
      sidePanel: {
        setOptions: async options => calls.push(['options', options]),
        setPanelBehavior: async options => calls.push(['behavior', options])
      }
    }

    await applyExtensionDisplayMode(false)

    expect(calls).toEqual([
      ['popup', { popup: 'index.html' }],
      ['behavior', { openPanelOnActionClick: false }],
      ['options', { path: 'index.html?surface=side-panel', enabled: false }]
    ])
  })

  test('opens hardware signing in an active tab without creating a window', async () => {
    const calls = []
    let openedWindow = false
    globalThis.chrome = {
      windows: { create: async () => (openedWindow = true) },
      tabs: {
        create: async options => {
          calls.push(options)
          return { id: 8 }
        }
      }
    }

    await expect(
      launchHardwareSignSurface('chrome-extension://wallet/index.html#/hardware/sign?req=x')
    ).resolves.toEqual({ id: 8 })
    expect(calls).toEqual([
      {
        url: 'chrome-extension://wallet/index.html#/hardware/sign?req=x',
        active: true
      }
    ])
    expect(openedWindow).toBe(false)
  })

  test('opens an approval in the source window side panel and falls back to a popup', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    const connectListeners = new Set()
    const documentUrl = `chrome-extension://${extensionId}/index.html?surface=side-panel`
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: {
          addListener(listener) {
            connectListeners.add(listener)
          }
        },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: 4,
              documentId: 'panel-doc',
              documentUrl
            }
          ]
        }
      },
      windows: {
        async getLastFocused() {
          return { id: 4, type: 'normal', left: 0, top: 20, width: 1000 }
        },
        async get(id) {
          if (id !== 4) throw new Error('missing window')
          return { id, type: 'normal', left: 0, top: 20, width: 1000 }
        },
        create: async options => {
          created.push(options)
          return { id: 11, tabs: [{ id: 12 }] }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }

    const messageListeners = new Set()
    const port = {
      name: 'extension-prompt-surface',
      sender: {
        id: extensionId,
        documentId: 'panel-doc',
        url: documentUrl
      },
      sent: [],
      postMessage(message) {
        this.sent.push(message)
        if (message.type === 'SHOW_PROMPT') {
          for (const listener of messageListeners) listener({ type: 'ROUTE', path: message.route })
        }
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener)
        }
      },
      onDisconnect: { addListener() {} }
    }
    const pending = openExtensionPrompt({
      sourceWindowId: 4,
      route: '/approval?requestId=abc',
      popupUrl: 'index.html#approval?requestId=abc'
    })
    await Promise.resolve()
    for (const listener of connectListeners) listener(port)
    for (const listener of messageListeners) listener({ type: 'REGISTER', windowId: 4 })
    const session = await pending
    expect(session.surface).toBe('side-panel')
    expect(created).toEqual([])
    expect(port.sent).toEqual([
      { type: 'SHOW_PROMPT', promptId: port.sent[0].promptId, route: '/approval?requestId=abc' }
    ])
    expect(isSidePanelPromptSender(port.sender, '/approval?requestId=abc')).toBe(true)
    expect(isSidePanelPromptSender(port.sender, '/approval?requestId=def')).toBe(false)
    expect(
      isSidePanelPromptSender(
        { ...port.sender, documentId: 'other-doc' },
        '/approval?requestId=abc'
      )
    ).toBe(false)

    globalThis.chrome.runtime.getContexts = async () => [
      {
        contextType: 'SIDE_PANEL',
        windowId: 9,
        documentId: 'other-doc',
        documentUrl
      }
    ]
    const popup = await openExtensionPrompt({
      sourceWindowId: 4,
      route: '/approval?requestId=def',
      popupUrl: 'index.html#approval?requestId=def'
    })
    expect(popup.surface).toBe('popup')
    expect(popup.windowId).toBe(11)
    expect(created[0].url).toBe('index.html#approval?requestId=def')
    expect(created[0].type).toBe('popup')
    session.finish()
    expect(isSidePanelPromptSender(port.sender, '/approval?requestId=abc')).toBe(false)
    popup.finish()
  })

  test('keeps a locked side panel on its unlock screen instead of opening a popup', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    const connectListeners = new Set()
    const documentUrl = `chrome-extension://${extensionId}/index.html`
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: {
          addListener(listener) {
            connectListeners.add(listener)
          }
        },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: 21,
              documentId: 'locked-panel',
              documentUrl
            }
          ]
        }
      },
      windows: {
        async get() {
          for (const listener of connectListeners) listener(port)
          for (const listener of messageListeners) {
            listener({ type: 'REGISTER', windowId: 21 })
            listener({ type: 'ROUTE', path: '/unlock?redirect=%2F' })
          }
          return { id: 21, type: 'normal', left: 0, top: 0, width: 1200 }
        },
        create: async options => {
          created.push(options)
          return { id: 30 }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }
    const messageListeners = new Set()
    const port = {
      name: 'extension-prompt-surface',
      sender: {
        id: extensionId,
        documentId: 'locked-panel',
        url: documentUrl
      },
      sent: [],
      postMessage(message) {
        this.sent.push(message)
        if (message.type === 'SHOW_PROMPT') {
          for (const listener of messageListeners) listener({ type: 'ROUTE', path: message.route })
        }
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener)
        }
      },
      onDisconnect: { addListener() {} }
    }

    const session = await openExtensionPrompt({
      sourceWindowId: 21,
      route: '/unlock?from=dapp',
      popupUrl: 'index.html#unlock?from=dapp'
    })

    expect(session.surface).toBe('side-panel')
    expect(created).toEqual([])
    expect(port.sent[0]).toMatchObject({ type: 'SHOW_PROMPT', route: '/unlock?from=dapp' })
    session.finish()
  })

  test('uses the open side panel when Chrome reports no window id', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    const connectListeners = new Set()
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: {
          addListener(listener) {
            connectListeners.add(listener)
          }
        },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: -1,
              documentId: 'unbound-panel',
              documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
            }
          ]
        }
      },
      windows: {
        async get() {
          for (const listener of connectListeners) listener(port)
          for (const listener of messageListeners) {
            listener({ type: 'REGISTER', windowId: 4 })
            listener({ type: 'ROUTE', path: '/unlock' })
          }
          return { id: 4, type: 'normal', left: 0, top: 0, width: 900 }
        },
        create: async options => {
          created.push(options)
          return { id: 31 }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }
    const messageListeners = new Set()
    const port = {
      name: 'extension-prompt-surface',
      sender: {
        id: extensionId,
        documentId: 'unbound-panel',
        url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
      },
      sent: [],
      postMessage(message) {
        this.sent.push(message)
        if (message.type === 'SHOW_PROMPT') {
          for (const listener of messageListeners) listener({ type: 'ROUTE', path: message.route })
        }
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener)
        }
      },
      onDisconnect: { addListener() {} }
    }

    const session = await openExtensionPrompt({
      sourceWindowId: 4,
      route: '/unlock?from=dapp',
      popupUrl: 'index.html#unlock?from=dapp'
    })
    expect(session.surface).toBe('side-panel')
    expect(created).toEqual([])
    session.finish()
  })

  test('uses the side panel when the port document id differs from getContexts', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    const connectListeners = new Set()
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: {
          addListener(listener) {
            connectListeners.add(listener)
          }
        },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: -1,
              documentId: 'context-doc',
              documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
            }
          ]
        }
      },
      windows: {
        async get() {
          for (const listener of connectListeners) listener(port)
          for (const listener of messageListeners) {
            listener({ type: 'REGISTER', windowId: 44 })
            listener({ type: 'ROUTE', path: '/' })
          }
          return { id: 44, type: 'normal', left: 0, top: 0, width: 900 }
        },
        create: async options => {
          created.push(options)
          return { id: 45 }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }
    const messageListeners = new Set()
    const port = {
      name: 'extension-prompt-surface',
      sender: {
        id: extensionId,
        documentId: 'port-doc',
        url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
      },
      sent: [],
      postMessage(message) {
        this.sent.push(message)
        if (message.type === 'SHOW_PROMPT') {
          for (const listener of messageListeners) listener({ type: 'ROUTE', path: message.route })
        }
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener)
        }
      },
      onDisconnect: { addListener() {} }
    }

    const session = await openExtensionPrompt({
      sourceWindowId: 44,
      route: '/approval?requestId=abc',
      popupUrl: 'index.html#approval?requestId=abc'
    })
    expect(session.surface).toBe('side-panel')
    expect(created).toEqual([])
    expect(port.sent[0]).toMatchObject({
      type: 'SHOW_PROMPT',
      route: '/approval?requestId=abc'
    })
    session.finish()
  })

  test('keeps connect in the side panel when the panel is still on its previous page', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    const connectListeners = new Set()
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: {
          addListener(listener) {
            connectListeners.add(listener)
          }
        },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: 52,
              documentId: 'open-panel',
              documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
            }
          ]
        }
      },
      windows: {
        async get() {
          for (const listener of connectListeners) listener(port)
          for (const listener of messageListeners) {
            listener({ type: 'REGISTER', windowId: 52 })
            listener({ type: 'ROUTE', path: '/' })
          }
          return { id: 52, type: 'normal', left: 0, top: 0, width: 900 }
        },
        create: async options => {
          created.push(options)
          return { id: 53 }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }
    const messageListeners = new Set()
    const port = {
      name: 'extension-prompt-surface',
      sender: {
        id: extensionId,
        documentId: 'open-panel',
        url: `chrome-extension://${extensionId}/index.html?surface=side-panel`
      },
      sent: [],
      postMessage(message) {
        this.sent.push(message)
        if (message.type === 'SHOW_PROMPT') {
          for (const listener of messageListeners) listener({ type: 'ROUTE', path: '/' })
        }
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener)
        }
      },
      onDisconnect: { addListener() {} }
    }

    const session = await openExtensionPrompt({
      sourceWindowId: 52,
      route: '/approval?requestId=abc',
      popupUrl: 'index.html#approval?requestId=abc'
    })
    expect(session.surface).toBe('side-panel')
    expect(created).toEqual([])
    expect(port.sent.some(message => message.type === 'SHOW_PROMPT')).toBe(true)
    expect(port.sent.some(message => message.type === 'FINISH_PROMPT')).toBe(false)
    session.finish()
  })

  test('opens a popup when the side panel never connects', async () => {
    const extensionId = 'prompt-surface-test'
    const created = []
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
        getURL: path => `chrome-extension://${extensionId}/${path}`,
        onConnect: { addListener() {} },
        async getContexts() {
          return [
            {
              contextType: 'SIDE_PANEL',
              windowId: 61,
              documentId: 'silent-panel',
              documentUrl: `chrome-extension://${extensionId}/index.html?surface=side-panel`
            }
          ]
        }
      },
      windows: {
        async get() {
          return { id: 61, type: 'normal', left: 0, top: 0, width: 900 }
        },
        create: async options => {
          created.push(options)
          return { id: 62, tabs: [{ id: 63 }] }
        },
        onRemoved: { addListener() {}, removeListener() {} },
        async remove() {}
      }
    }

    const session = await openExtensionPrompt({
      sourceWindowId: 61,
      route: '/approval?requestId=abc',
      popupUrl: 'index.html#approval?requestId=abc'
    })
    expect(session.surface).toBe('popup')
    expect(session.windowId).toBe(62)
    expect(created[0].url).toBe('index.html#approval?requestId=abc')
    session.finish()
  })
})
