import '@atlaskit/pragmatic-drag-and-drop-unit-testing/dom-rect-polyfill'
import '@atlaskit/pragmatic-drag-and-drop-unit-testing/drag-event-polyfill'

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
if (actEnvironment.IS_REACT_ACT_ENVIRONMENT === undefined) {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => {
      data.clear()
    },
    getItem: (key: string) => data.get(String(key)) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(String(key))
    },
    setItem: (key: string, value: string) => {
      data.set(String(key), String(value))
    },
  }
}

// Recent Node versions expose an experimental localStorage getter that is
// undefined without --localstorage-file, which also prevents happy-dom from
// supplying its own. Install without reading that getter (doing so emits a
// warning in every worker); individual files may still replace the storage
// object when they need a specialized double.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: createMemoryStorage(),
})
