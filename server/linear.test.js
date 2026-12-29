import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deleteLinearTicketsForUid } from './linear.js'

const UID = 'uid-abc123'

/**
 * `handler` maps each graphql request body to a response body.
 */
async function withMockedLinear(handler, callback) {
  const originalToken = process.env.LINEAR_TOKEN
  const originalTeam = process.env.LINEAR_TEAM
  const originalFetch = globalThis.fetch
  process.env.LINEAR_TOKEN = 'lin_test'
  process.env.LINEAR_TEAM = 'TB'
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    const payload = await handler(body, calls)
    return { ok: true, status: 200, json: async () => payload }
  }
  try {
    await callback()
  } finally {
    globalThis.fetch = originalFetch
    if (originalToken === undefined) delete process.env.LINEAR_TOKEN
    else process.env.LINEAR_TOKEN = originalToken
    if (originalTeam === undefined) delete process.env.LINEAR_TEAM
    else process.env.LINEAR_TEAM = originalTeam
  }
  return calls
}

function searchResponse(nodes, hasNextPage = false, endCursor = null) {
  return {
    data: {
      issueSearch: {
        nodes,
        pageInfo: { hasNextPage, endCursor },
      },
    },
  }
}

function isSearch(body) {
  return body.query.includes('issueSearch')
}
function isResolve(body) {
  return body.query.includes('ResolveTicket')
}
function isDelete(body) {
  return body.query.includes('issueDelete')
}

test('no-op when Linear is not configured', async () => {
  const originalToken = process.env.LINEAR_TOKEN
  const originalTeam = process.env.LINEAR_TEAM
  delete process.env.LINEAR_TOKEN
  delete process.env.LINEAR_TEAM
  const originalFetch = globalThis.fetch
  let fetched = false
  globalThis.fetch = async () => {
    fetched = true
    throw new Error('should not fetch')
  }
  try {
    await deleteLinearTicketsForUid({ uid: UID, ticketIds: ['TB-1'] })
    assert.equal(fetched, false)
  } finally {
    globalThis.fetch = originalFetch
    if (originalToken !== undefined) process.env.LINEAR_TOKEN = originalToken
    if (originalTeam !== undefined) process.env.LINEAR_TEAM = originalTeam
  }
})

test('deletes search hits whose descriptions contain the uid', async () => {
  const deleted = []
  const calls = await withMockedLinear(
    (body) => {
      if (isSearch(body)) {
        return searchResponse([
          { id: 'uuid-1', description: `reporter uid \`${UID}\` text` },
          { id: 'uuid-2', description: 'unrelated ticket' },
        ])
      }
      if (isDelete(body)) {
        deleted.push(body.variables.id)
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected query')
    },
    () => deleteLinearTicketsForUid({ uid: UID }),
  )
  assert.deepEqual(deleted, ['uuid-1'])
  assert.ok(calls.some(isSearch))
})

test('permanent delete is requested', async () => {
  let sawPermanent = false
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) {
        return searchResponse([
          { id: 'uuid-1', description: `uid ${UID}` },
        ])
      }
      if (isDelete(body)) {
        if (body.query.includes('permanentlyDelete: true')) sawPermanent = true
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected')
    },
    () => deleteLinearTicketsForUid({ uid: UID }),
  )
  assert.equal(sawPermanent, true)
})

test('resolves doc ticket identifiers the search index misses', async () => {
  const deleted = []
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) return searchResponse([])
      if (isResolve(body)) {
        assert.equal(body.variables.id, 'TB-77')
        return {
          data: { issue: { id: 'uuid-77', description: `x ${UID} y` } },
        }
      }
      if (isDelete(body)) {
        deleted.push(body.variables.id)
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected')
    },
    () => deleteLinearTicketsForUid({ uid: UID, ticketIds: ['TB-77'] }),
  )
  assert.deepEqual(deleted, ['uuid-77'])
})

test('skips resolution when the ticket is already gone', async () => {
  const deleted = []
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) return searchResponse([])
      if (isResolve(body)) return { data: { issue: null } }
      if (isDelete(body)) {
        deleted.push(body.variables.id)
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected')
    },
    () => deleteLinearTicketsForUid({ uid: UID, ticketIds: ['TB-99'] }),
  )
  assert.deepEqual(deleted, [])
})

test('never deletes a candidate whose description lacks the exact uid', async () => {
  const deleted = []
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) {
        return searchResponse([
          // tokenization false positive: similar but not the uid
          { id: 'uuid-1', description: 'some other user text' },
        ])
      }
      if (isResolve(body)) {
        return {
          data: { issue: { id: 'uuid-2', description: 'foreign ticket' } },
        }
      }
      if (isDelete(body)) {
        deleted.push(body.variables.id)
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected')
    },
    () => deleteLinearTicketsForUid({ uid: UID, ticketIds: ['TB-5'] }),
  )
  assert.deepEqual(deleted, [])
})

test('paginates search results', async () => {
  const deleted = []
  let searchCalls = 0
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) {
        searchCalls += 1
        if (searchCalls === 1) {
          return searchResponse(
            [{ id: 'uuid-1', description: UID }],
            true,
            'cursor-1',
          )
        }
        assert.equal(body.variables.after, 'cursor-1')
        return searchResponse([{ id: 'uuid-2', description: UID }])
      }
      if (isDelete(body)) {
        deleted.push(body.variables.id)
        return { data: { issueDelete: { success: true } } }
      }
      throw new Error('unexpected')
    },
    () => deleteLinearTicketsForUid({ uid: UID }),
  )
  assert.equal(searchCalls, 2)
  assert.deepEqual(deleted.sort(), ['uuid-1', 'uuid-2'])
})

test('throws when search fails so the deletion pass retries', async () => {
  await assert.rejects(
    withMockedLinear(
      (body) => {
        if (isSearch(body)) return { errors: [{ message: 'boom' }] }
        throw new Error('unexpected')
      },
      () => deleteLinearTicketsForUid({ uid: UID }),
    ),
  )
})

test('throws when any deletion fails', async () => {
  await assert.rejects(
    withMockedLinear(
      (body) => {
        if (isSearch(body)) {
          return searchResponse([{ id: 'uuid-1', description: UID }])
        }
        if (isDelete(body)) {
          return { data: { issueDelete: { success: false } } }
        }
        throw new Error('unexpected')
      },
      () => deleteLinearTicketsForUid({ uid: UID }),
    ),
    /linear_ticket_delete_failed/,
  )
})

test('treats deleting an already-deleted ticket as success', async () => {
  await withMockedLinear(
    (body) => {
      if (isSearch(body)) {
        return searchResponse([{ id: 'uuid-1', description: UID }])
      }
      if (isDelete(body)) {
        return { errors: [{ message: 'Entity not found' }] }
      }
      throw new Error('unexpected')
    },
    async () => {
      await deleteLinearTicketsForUid({ uid: UID })
    },
  )
})
