import type { RunAlarmView } from './iosAlarms'
import type { RunAlarmDeliveryAdapter } from './runAlarmDelivery'
import type { AlarmCapabilities } from './nativeBridge'

const MAX_TIMEOUT_MS = 2_100_000_000

/** DOM event emitted in the leader tab when a web alarm notification is clicked. */
export const WEB_RUN_ALARM_NOTIFICATION_EVENT = 'time-block:web-run-alarm-notification'

function notificationApi(): typeof Notification | null {
  return typeof Notification === 'undefined' ? null : Notification
}

export function webNotificationCapabilities(): AlarmCapabilities {
  const api = notificationApi()
  const supported = typeof api === 'function'
  const authorization = supported ? api.permission : 'unsupported'
  return {
    supported,
    authorization,
    delivery: supported ? 'notifications' : 'unavailable',
    osVersion: 'web',
  }
}

function notificationWarning(authorization: string): string | null {
  if (authorization === 'granted') return null
  if (authorization === 'denied') {
    return 'Browser notifications are off. Alarms still ring in this browser while it stays open.'
  }
  if (authorization === 'unsupported') {
    return 'This browser cannot show hidden-tab notifications. Alarms still ring while it stays open.'
  }
  return 'Enable browser notifications for a best-effort alarm cue when this tab is hidden.'
}

/**
 * Browser delivery adapter. The in-page alert is owned by the scheduler/app
 * clock; this adapter adds only best-effort Notification cues for a hidden or
 * unfocused leader tab. Notifications cannot outlive the browser/page, so
 * denial or lack of support is partial web delivery rather than a hard failure.
 */
export function createWebRunAlarmDeliveryAdapter(): RunAlarmDeliveryAdapter & {
  requestPermission(): Promise<boolean>
} {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const notifications = new Map<string, Notification>()

  function clearTimer(key: string): void {
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
  }

  function clearAll(): void {
    for (const key of timers.keys()) clearTimer(key)
    for (const notification of notifications.values()) {
      try {
        notification.close()
      } catch {
        // closing an already-dismissed notification is best-effort
      }
    }
    notifications.clear()
  }

  function shouldShowForBackgroundedTab(): boolean {
    if (typeof document === 'undefined') return false
    if (document.visibilityState !== 'visible') return true
    return !document.hasFocus()
  }

  function present(alarm: RunAlarmView): void {
    const api = notificationApi()
    if (!api || api.permission !== 'granted') return
    if (!shouldShowForBackgroundedTab()) return
    try {
      const notification = new api(alarm.alertTitle, {
        body: alarm.alertBody,
        tag: alarm.key,
        requireInteraction: true,
      })
      notifications.set(alarm.key, notification)
      notification.onclick = () => {
        try {
          window.focus()
        } catch {
          // some browsers do not allow focusing from a notification click
        }
        window.dispatchEvent(
          new CustomEvent(WEB_RUN_ALARM_NOTIFICATION_EVENT, {
            detail: { key: alarm.key, fireAt: alarm.fireAt },
          }),
        )
        notification.close()
        notifications.delete(alarm.key)
      }
      notification.onclose = () => {
        if (notifications.get(alarm.key) === notification) {
          notifications.delete(alarm.key)
        }
      }
    } catch {
      // Notification construction itself is best-effort browser behavior.
    }
  }

  function schedule(api: typeof Notification, alarm: RunAlarmView): void {
    clearTimer(alarm.key)
    const arm = () => {
      const remaining = alarm.fireAt - Date.now()
      if (remaining <= 0) {
        present(alarm)
        return
      }
      const timer = setTimeout(arm, Math.min(remaining, MAX_TIMEOUT_MS))
      timers.set(alarm.key, timer)
    }
    if (api.permission === 'granted') arm()
  }

  const currentResult = () => {
    const capabilities = webNotificationCapabilities()
    return {
      capabilities,
      warning: notificationWarning(capabilities.authorization),
      delivery:
        capabilities.supported && capabilities.authorization === 'granted'
          ? ('notifications' as const)
          : ('partial' as const),
    }
  }

  return {
    async prepareDelivery() {
      const capabilities = webNotificationCapabilities()
      return {
        delivery: capabilities.supported ? 'notifications' : 'unavailable',
        capabilities,
      }
    },

    async syncEmpty() {
      clearAll()
    },

    async emptyDeliveryResult() {
      const result = currentResult()
      // Browser Notification capability is not itself an armed alarm. An empty
      // desired set publishes unavailable so cross-device copy never says a
      // bare open browser has alarms actively armed; permission hints are also
      // irrelevant until another future alarm exists.
      return { ...result, delivery: 'unavailable', warning: null }
    },

    async sync(alarms, _preparation) {
      const api = notificationApi()
      const desired = new Set(alarms.map((alarm) => alarm.key))
      for (const key of [...timers.keys()]) {
        if (!desired.has(key)) clearTimer(key)
      }
      for (const [key, notification] of [...notifications]) {
        if (!desired.has(key)) {
          notification.close()
          notifications.delete(key)
        }
      }
      if (api) {
        for (const alarm of alarms) schedule(api, alarm)
      }
      return currentResult()
    },

    async cancelAll() {
      clearAll()
    },

    async requestPermission() {
      const api = notificationApi()
      if (!api || api.permission !== 'default') return api?.permission === 'granted'
      try {
        return (await api.requestPermission()) === 'granted'
      } catch {
        return false
      }
    },
  }
}
