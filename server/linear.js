// Shared Linear API helpers.
//
// linearGraphql is the single transport for both problem-report filing
// (problemReports.js) and account-deletion ticket erasure
// (accountDeletion.js). Linear personal API keys go in the Authorization
// header verbatim — unlike most APIs there is no Bearer prefix. GraphQL
// returns 200 even for partial failures, so callers must check the errors
// array.
//
// Required env:
//   LINEAR_TOKEN   personal API key
//   LINEAR_TEAM    team key, e.g. TB (only needed for issue creation)

const LINEAR_TIMEOUT_MS = 12_000
const SEARCH_PAGE_SIZE = 50
const SEARCH_MAX_RESULTS = 250

export function linearConfigured() {
  return Boolean(process.env.LINEAR_TOKEN && process.env.LINEAR_TEAM)
}

export async function linearGraphql(query, variables) {
  const response = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: {
      Authorization: process.env.LINEAR_TOKEN,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(LINEAR_TIMEOUT_MS),
  })
  const body = await response.json().catch(() => ({}))
  return { ok: response.ok, status: response.status, body }
}

/**
 * Full-text search for issues whose content mentions the uid. Every
 * problem-report ticket embeds the reporter uid in its body, so this finds
 * tickets even after their Firestore report document has TTL-expired.
 * Returns candidates with their descriptions so callers can verify exact
 * containment — search tokenization can false-positive, and deletion is
 * permanent, so never trust the search hit alone.
 */
async function searchTicketCandidates(uid) {
  const candidates = new Map()
  let after
  for (;;) {
    const { ok, body } = await linearGraphql(
      `query TicketSearch($term: String!, $after: String, $first: Int!) {
        issueSearch(query: $term, after: $after, first: $first, includeArchived: true) {
          nodes { id description }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { term: uid, after, first: SEARCH_PAGE_SIZE },
    )
    const connection = body?.data?.issueSearch
    if (!ok || body?.errors || !connection) {
      throw new Error('linear_search_failed')
    }
    for (const node of connection.nodes ?? []) {
      if (node?.id && typeof node.description === 'string') {
        candidates.set(node.id, node.description)
      }
    }
    if (candidates.size >= SEARCH_MAX_RESULTS) break
    if (!connection.pageInfo?.hasNextPage) break
    after = connection.pageInfo.endCursor
    if (!after) break
  }
  return candidates
}

/**
 * Resolve a human identifier (TB-123, as stored on report docs) to the
 * issue UUID and description. Returns null when the issue is already gone.
 */
async function resolveTicketIdentifier(identifier) {
  const { ok, body } = await linearGraphql(
    `query ResolveTicket($id: String!) {
      issue(id: $id) { id description }
    }`,
    { id: identifier },
  )
  if (!ok || body?.errors) {
    const message = JSON.stringify(body?.errors ?? body)
    if (/not found|entity|exist/i.test(message)) return null
    throw new Error('linear_resolve_failed')
  }
  const issue = body?.data?.issue
  return issue?.id ? issue : null
}

async function permanentlyDeleteIssue(id) {
  const { ok, body } = await linearGraphql(
    `mutation DeleteTicket($id: String!) {
      issueDelete(id: $id, permanentlyDelete: true) { success }
    }`,
    { id },
  )
  if (!ok || body?.errors || body?.data?.issueDelete?.success !== true) {
    const message = JSON.stringify(body?.errors ?? body)
    // Already gone — treat as success so retries converge.
    if (/not found|entity|exist/i.test(message)) return true
    return false
  }
  return true
}

/**
 * Permanently delete every Linear ticket filed for a user's problem
 * reports. Candidates come from two independent sources: full-text search
 * for the uid (durable — survives Firestore TTL of the report docs) and
 * the ticket identifiers stored on any surviving report docs (covers
 * tickets filed too recently to be indexed). A candidate is deleted only
 * when its description verifiably contains the exact uid — search false
 * positives and foreign tickets must never be touched.
 *
 * Throws when any part of the inventory or deletion fails so the account
 * deletion retry loop re-attempts the whole step; already-deleted tickets
 * simply do not reappear.
 */
export async function deleteLinearTicketsForUid({ uid, ticketIds = [] }) {
  // Erasure needs only the token — unlike filing it never resolves the
  // team, so a missing LINEAR_TEAM must not silently skip deletion.
  if (!process.env.LINEAR_TOKEN) return
  const candidates = await searchTicketCandidates(uid)

  for (const identifier of ticketIds) {
    if (typeof identifier !== 'string' || !identifier) continue
    const resolved = await resolveTicketIdentifier(identifier)
    if (
      resolved?.id &&
      typeof resolved.description === 'string' &&
      !candidates.has(resolved.id)
    ) {
      candidates.set(resolved.id, resolved.description)
    }
  }

  const targets = [...candidates.entries()].filter(([, description]) =>
    description.includes(uid),
  )

  const failures = []
  for (let offset = 0; offset < targets.length; offset += 4) {
    await Promise.all(
      targets.slice(offset, offset + 4).map(async ([id]) => {
        if (!(await permanentlyDeleteIssue(id))) failures.push(id)
      }),
    )
  }
  if (failures.length > 0) throw new Error('linear_ticket_delete_failed')
}
