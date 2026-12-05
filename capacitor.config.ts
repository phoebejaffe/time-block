import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'day.timeblock.app',
  appName: 'Time Block',
  webDir: 'dist',
  ios: {
    // Serve the bundle over https so gapi/Firestore requests look like the
    // production origin family rather than capacitor://.
    scheme: 'https',
  },
  experimental: {
    ios: {
      spm: {
        // Deployment target 18 makes Capacitor emit `platforms: [.iOS(.v18)]`,
        // which requires PackageDescription 6.0 — tools 5.9 can't parse it.
        swiftToolsVersion: '6.0',
      },
    },
  },
}

export default config
