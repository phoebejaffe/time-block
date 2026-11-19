import { Capacitor } from '@capacitor/core'

/** True when running inside the native iOS shell (WKWebView), false on web. */
export function isIOS(): boolean {
  return Capacitor.getPlatform() === 'ios'
}
