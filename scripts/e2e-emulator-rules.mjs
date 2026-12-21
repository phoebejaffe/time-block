// Rules regression harness for the problem-report storage/firestore rules.
// Usage: firebase emulators:exec --project demo-rules 'node scripts/e2e-emulator-rules.mjs'
// (needs a JDK for the firestore emulator; storage-only checks work without)
import { initializeApp } from 'firebase/app'
import { getAuth, signInAnonymously, connectAuthEmulator } from 'firebase/auth'
import { getStorage, ref, uploadBytes, connectStorageEmulator } from 'firebase/storage'
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore'

process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199'
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'

const app = initializeApp({
  projectId: 'demo-rules',
  apiKey: 'fake',
  storageBucket: 'demo-rules.appspot.com',
})
const auth = getAuth(app)
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
const storage = getStorage(app)
connectStorageEmulator(storage, '127.0.0.1', 9199)
const db = getFirestore(app)
connectFirestoreEmulator(db, '127.0.0.1', 8080)

const cred = await signInAnonymously(auth)
const uid = cred.user.uid
console.log('signed in as', uid)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

try {
  await uploadBytes(
    ref(storage, `problemReports/${uid}/report-1/att-0-test.png`),
    PNG,
    { contentType: 'image/png' },
  )
  console.log('PASS  image upload accepted')
} catch (err) {
  console.log('FAIL  image upload:', err.message)
}
try {
  await uploadBytes(
    ref(storage, `problemReports/${uid}/report-1/att-4-test.png`),
    PNG,
    { contentType: 'image/png' },
  )
  console.log('FAIL  att-4 was accepted (should be rejected)')
} catch {
  console.log('PASS  att-4 index rejected')
}
try {
  await uploadBytes(
    ref(storage, `problemReports/${uid}/report-1/att-0-evil.png`),
    new Blob(['x'], { type: 'text/plain' }),
    { contentType: 'text/plain' },
  )
  console.log('FAIL  text/plain was accepted')
} catch {
  console.log('PASS  text/plain rejected')
}
process.exit(0)
