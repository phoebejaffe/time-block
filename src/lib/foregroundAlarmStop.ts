import { logDiagnostic } from './appDiagnostics'
import { scopedRunAlarmDeliveryKey } from './iosAlarms'
import { TimeBlockBridge } from './nativeBridge'
import { isIOS } from './platform'

/**
 * Foreground Stop/Delay covers the system alarm only on native iOS. Web
 * alarms are already owned by the in-page alert, so there is no native bridge
 * call to make (or fail) when those buttons are pressed in a browser.
 */
export function stopForegroundSystemAlarm(key: string, runId?: string): void {
  if (!isIOS()) return
  const deliveryKey = runId ? scopedRunAlarmDeliveryKey(runId, key) : key
  void TimeBlockBridge.stopAlarm({ key: deliveryKey }).catch((err) => {
    logDiagnostic('alarm', 'foreground-stop-native-error', {
      key,
      message: err instanceof Error ? err.message : String(err),
    })
  })
}
