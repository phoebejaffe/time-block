import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProblemReportHandler } from './problemReports.js'

const FIELD_VALUES = {
  serverTimestamp: Symbol('serverTimestamp'),
  delete: Symbol('delete'),
}

function fakeAdmin() {
  return {
    auth: () => ({
      verifyIdToken: async (token) => {
        if (token === 'good-token') return { uid: 'uid-123' }
        throw new Error('bad token')
      },
    }),
    firestore: {
      FieldValue: {
        serverTimestamp: () => FIELD_VALUES.serverTimestamp,
        delete: () => FIELD_VALUES.delete,
      },
    },
  }
}

function fakeDb(report) {
  const docs = new Map()
  if (report) docs.set(`problemReports/${report.reportId}`, { ...report })
  const updates = []
  const makeRef = (path) => ({
    get: async () => {
      const value = docs.get(path)
      return {
        exists: value != null,
        data: () => (value ? { ...value } : undefined),
      }
    },
    update: async (fields) => {
      updates.push({ path, fields })
      const current = docs.get(path) ?? {}
      const next = { ...current }
      for (const [key, value] of Object.entries(fields)) {
        if (value === FIELD_VALUES.delete) delete next[key]
        else next[key] = value
      }
      docs.set(path, next)
    },
  })
  return {
    updates,
    docs,
    doc: (path) => makeRef(path),
    runTransaction: async (fn) =>
      fn({
        get: (ref) => ref.get(),
        update: (ref, fields) => ref.update(fields),
      }),
  }
}

function fakeBucket() {
  const signed = []
  return {
    signed,
    file: (path) => ({
      getSignedUrl: async () => {
        signed.push(path)
        return [`https://storage.test/signed?path=${encodeURIComponent(path)}`]
      },
    }),
  }
}

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
    },
  }
}

function validReport(overrides = {}) {
  return {
    reportId: 'report-abc',
    uid: 'uid-123',
    reporterEmail: 'user@example.com',
    summary: 'alarm silent',
    description: 'nothing played',
    attachments: [
      {
        name: 'shot.png',
        size: 1024 * 1024,
        contentType: 'image/png',
        storagePath: 'problemReports/uid-123/report-abc/att-0-shot.png',
      },
    ],
    expiresAt: { toMillis: () => Date.now() + 7 * 24 * 3600 * 1000 },
    ...overrides,
  }
}

function withEnv(fn) {
  return async () => {
    const saved = { ...process.env }
    process.env.LINEAR_TOKEN = 'lin_api_test'
    process.env.LINEAR_TEAM = 'TB'
    const originalFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init })
      const query = JSON.parse(init.body).query ?? ''
      if (query.includes('teams')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { teams: { nodes: [{ id: 'team-uuid-1', key: 'TB' }] } },
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            issueCreate: {
              success: true,
              issue: { id: 'x', identifier: 'TB-42' },
            },
          },
        }),
      }
    }
    try {
      await fn(calls)
    } finally {
      globalThis.fetch = originalFetch
      process.env = saved
    }
  }
}

function post(body) {
  return { body }
}

test(
  'files a Linear ticket with signed attachment links',
  withEnv(async (calls) => {
    const db = fakeDb(validReport())
    const bucket = fakeBucket()
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db,
      bucket,
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)

    assert.equal(res.statusCode, 200)
    assert.equal(res.body.ticketId, 'TB-42')
    assert.deepEqual(bucket.signed, [
      'problemReports/uid-123/report-abc/att-0-shot.png',
    ])
    const issueCall = calls.find((call) =>
      JSON.parse(call.init.body).query?.includes('issueCreate'),
    )
    assert.equal(issueCall.url, 'https://api.linear.app/graphql')
    assert.equal(
      issueCall.init.headers.Authorization,
      'lin_api_test',
      'personal keys go verbatim, no Bearer prefix',
    )
    const { input } = JSON.parse(issueCall.init.body).variables
    assert.equal(input.teamId, 'team-uuid-1')
    assert.equal(input.title, 'alarm silent')
    assert.match(input.description, /user@example\.com/)
    assert.match(input.description, /nothing played/)
    assert.match(input.description, /storage\.test\/signed/)
    assert.match(input.description, /problemReports\/report-abc/)
    assert.ok(!input.description.includes('att-0-shot.png`'), 'no raw paths needed')

    const ticketUpdate = db.updates.find(
      (update) => 'ticketId' in update.fields,
    )
    assert.equal(ticketUpdate.fields.ticketId, 'TB-42')
    assert.equal(
      ticketUpdate.fields.ticketClaimedAt,
      FIELD_VALUES.delete,
    )
  }),
)

test(
  'dedupes when the report already has a ticket',
  withEnv(async (calls) => {
    const db = fakeDb(validReport({ ticketId: 'TB-9' }))
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db,
      bucket: fakeBucket(),
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)
    assert.equal(res.body.ticketId, 'TB-9')
    assert.equal(res.body.existing, true)
    assert.equal(
      calls.filter((call) =>
        JSON.parse(call.init.body).query?.includes('issueCreate'),
      ).length,
      0,
    )
  }),
)

test(
  'rejects foreign or missing reports',
  withEnv(async () => {
    const db = fakeDb(validReport({ uid: 'someone-else' }))
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db,
      bucket: fakeBucket(),
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)
    assert.equal(res.statusCode, 403)

    const db2 = fakeDb(null)
    const handler2 = createProblemReportHandler({
      admin: fakeAdmin(),
      db: db2,
      bucket: fakeBucket(),
    })
    const res2 = fakeRes()
    await handler2(
      post({ idToken: 'good-token', reportId: 'report-abc' }),
      res2,
    )
    assert.equal(res2.statusCode, 404)
  }),
)

test(
  'rejects bad tokens and malformed ids',
  withEnv(async () => {
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db: fakeDb(validReport()),
      bucket: fakeBucket(),
    })
    const res = fakeRes()
    await handler(post({ idToken: 'bad', reportId: 'report-abc' }), res)
    assert.equal(res.statusCode, 401)
    const res2 = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'bad/id' }), res2)
    assert.equal(res2.statusCode, 400)
  }),
)

test(
  'never signs paths outside the report prefix',
  withEnv(async () => {
    const db = fakeDb(
      validReport({
        attachments: [
          {
            name: 'evil.png',
            size: 1,
            contentType: 'image/png',
            storagePath: 'users/someone-else/sounds/custom-abc.wav',
          },
        ],
      }),
    )
    const bucket = fakeBucket()
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db,
      bucket,
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(bucket.signed, [])
  }),
)

test('answers 503 when Linear is unconfigured', async () => {
  const saved = { ...process.env }
  delete process.env.LINEAR_TOKEN
  delete process.env.LINEAR_TEAM
  try {
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db: fakeDb(validReport()),
      bucket: fakeBucket(),
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)
    assert.equal(res.statusCode, 503)
    assert.equal(res.body.error, 'ticketing_unconfigured')
  } finally {
    process.env = saved
  }
})

test(
  'conflicts while a fresh claim lease is held',
  withEnv(async () => {
    const db = fakeDb(
      validReport({
        ticketClaimedAt: { toMillis: () => Date.now() - 1000 },
      }),
    )
    const handler = createProblemReportHandler({
      admin: fakeAdmin(),
      db,
      bucket: fakeBucket(),
    })
    const res = fakeRes()
    await handler(post({ idToken: 'good-token', reportId: 'report-abc' }), res)
    assert.equal(res.statusCode, 409)
  }),
)
