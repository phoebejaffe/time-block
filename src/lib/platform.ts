import { Capacitor } from '@capacitor/core'

/** True when running inside the native iOS shell (WKWebView), false on web. */
export function isIOS(): boolean {
  return Capacitor.getPlatform() === 'ios'
}

/** Exposes the native/web platform to CSS before React mounts. */
export function seedPlatform(): void {
  document.documentElement.dataset.platform = Capacitor.getPlatform()
}
