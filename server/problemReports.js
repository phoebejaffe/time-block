// Problem-report triage tickets.
//
// The app writes problemReports/{reportId} (Firestore, create-only for
// clients) plus optional attachments in Cloud Storage, then calls
// POST /problem-report with {idToken, reportId}. This handler verifies the
// caller owns the report, mints short-lived signed URLs for its attachments
// (they die with the objects, which the bucket lifecycle deletes after 7
// days), and files one Linear issue per report. The issue carries the
// report text, the reporter's email, and the links — the raw diagnostics
// log stays in Firestore (the ticket names the document) so support traffic
// in Linear never holds more than the user typed.
//
// Dedupe: the report doc's ticketId is the idempotency key. A two-minute
// ticketClaimedAt lease excludes concurrent filings; the lease is cleared
// on failure so the client retry can claim again.
//
// Required env:
//   LINEAR_TOKEN   personal API key (Authorization: <key>, no Bearer prefix)
//   LINEAR_TEAM    team key, e.g. TB

const REPORT_ID_RE = /^[A-Za-z0-9-]{1,128}$/
const CLAIM_LEASE_MS = 2 * 60 * 1000
const SIGNED_URL_MAX_MS = 6.9 * 24 * 3600 * 1000 // V4 signed-url ceiling is 7d
const LINEAR_TIMEOUT_MS = 12_000
const LINEAR_TITLE_MAX = 255 // defensive cap; Linear titles are effectively unbounded

let cachedTeamId = null

function linearConfigured() {
  return Boolean(process.env.LINEAR_TOKEN && process.env.LINEAR_TEAM)
}

// Linear personal API keys go in the Authorization header verbatim —
// unlike most APIs there is no Bearer prefix. GraphQL returns 200 even for
// partial failures, so callers must check the errors array.
async function linearGraphql(query, variables) {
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

async function resolveTeamId() {
  if (cachedTeamId) return cachedTeamId
  const wanted = process.env.LINEAR_TEAM
  const { ok, body } = await linearGraphql(
    'query { teams(first: 100) { nodes { id key } } }',
  )
  const teams = body?.data?.teams?.nodes
  if (!ok || !Array.isArray(teams)) {
    throw new Error('linear_team_lookup_failed')
  }
  const match = teams.find((team) => team.key === wanted || team.id === wanted)
  if (!match) throw new Error('linear_team_not_found')
  cachedTeamId = match.id
  return cachedTeamId
}

function escapeMarkdown(text) {
  return text.replace(/([\\`*_[\]<>#])/g, '\\$1')
}

function attachmentPrefix(uid, reportId) {
  return `problemReports/${uid}/${reportId}/att-`
}

/** Only mint links for objects the report could legitimately own — the
 * attachments metadata is client-written, so never trust it blindly. */
function validAttachments(data, uid, reportId) {
  if (!Array.isArray(data.attachments)) return []
  const prefix = attachmentPrefix(uid, reportId)
  return data.attachments
    .filter(
      (attachment) =>
        attachment &&
        typeof attachment.storagePath === 'string' &&
        attachment.storagePath.startsWith(prefix) &&
        attachment.storagePath.length < prefix.length + 180 &&
        typeof attachment.name === 'string',
    )
    .slice(0, 4)
}

async function signedAttachmentLinks(bucket, attachments, expiresAtMs) {
  const expiry = Math.min(expiresAtMs, Date.now() + SIGNED_URL_MAX_MS)
  const links = []
  for (const attachment of attachments) {
    const sizeMb = `${Math.max(0.1, Math.round((attachment.size / (1024 * 1024)) * 10) / 10)} MB`
    try {
      const [url] = await bucket.file(attachment.storagePath).getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: expiry,
      })
      links.push(
        `- [${escapeMarkdown(attachment.name)}](${url}) (${sizeMb})`,
      )
    } catch (err) {
      console.error(
        `problem-report: signed-url failed for ${attachment.storagePath}:`,
        err?.message || err,
      )
      links.push(`- ${escapeMarkdown(attachment.name)} (${sizeMb}, link unavailable)`)
    }
  }
  return links
}

function buildIssueBody(data, uid, reportId, links) {
  const lines = []
  const email =
    typeof data.reporterEmail === 'string' && data.reporterEmail
      ? data.reporterEmail
      : '(no email on account)'
  lines.push(`**Reporter:** ${escapeMarkdown(email)} (uid \`${uid}\`)`)
  lines.push('')
  lines.push(escapeMarkdown(data.description || '').trim() || '_(no details)_')
  lines.push('')
  if (typeof data.deviceLabel === 'string' && data.deviceLabel) {
    const bits = [data.deviceLabel]
    if (data.platform) bits.push(data.platform)
    if (data.appBuildTime) bits.push(`build ${data.appBuildTime}`)
    lines.push(`**Device:** ${escapeMarkdown(bits.join(' · '))}`)
    lines.push('')
  }
  if (links.length > 0) {
    lines.push('**Attachments** (links expire with the files, 7 days after filing):')
    lines.push('')
    lines.push(...links)
    lines.push('')
  }
  lines.push('---')
  lines.push(
    `Diagnostics (if consented) are in Firestore document \`problemReports/${reportId}\` — the log, attachments, and report self-delete 7 days after filing.`,
  )
  return lines.join('\n')
}

export function createProblemReportHandler({ admin, db, bucket }) {
  return async function handleProblemReport(req, res) {
    if (!linearConfigured()) {
      res.status(503).json({ error: 'ticketing_unconfigured' })
      return
    }
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : ''
    const reportId =
      typeof req.body?.reportId === 'string' ? req.body.reportId : ''
    if (!idToken || !REPORT_ID_RE.test(reportId)) {
      res.status(400).json({ error: 'bad_request' })
      return
    }

    let uid
    try {
      uid = (await admin.auth().verifyIdToken(idToken)).uid
    } catch {
      res.status(401).json({ error: 'bad_token' })
      return
    }
    if (
      (await db.doc(`accountDeletionTombstones/${uid}`).get()).exists
    ) {
      res.status(410).json({ error: 'account_deleting' })
      return
    }

    const ref = db.doc(`problemReports/${reportId}`)
    // Claim the filing lease. The transaction is the concurrency boundary:
    // exactly one caller can move a doc without a fresh lease into the
    // claimed state.
    const claim = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(ref)
      if (!snap.exists) return { error: 404 }
      const data = snap.data()
      if (data.uid !== uid) return { error: 403 }
      if (typeof data.ticketId === 'string' && data.ticketId) {
        return { ticketId: data.ticketId }
      }
      const claimedMs = data.ticketClaimedAt?.toMillis?.() ?? 0
      if (Date.now() - claimedMs < CLAIM_LEASE_MS) return { error: 409 }
      transaction.update(ref, {
        ticketClaimedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      return { claimed: true }
    })
    if (claim.ticketId) {
      res.json({ ok: true, ticketId: claim.ticketId, existing: true })
      return
    }
    if (claim.error === 404) {
      res.status(404).json({ error: 'report_not_found' })
      return
    }
    if (claim.error === 403) {
      res.status(403).json({ error: 'not_owner' })
      return
    }
    if (claim.error === 409) {
      res.status(409).json({ error: 'ticket_in_progress' })
      return
    }

    try {
      const snap = await ref.get()
      const data = snap.data()
      const attachments = validAttachments(data, uid, reportId)
      const expiresAtMs = data.expiresAt?.toMillis?.() ?? Date.now() + SIGNED_URL_MAX_MS
      const links = await signedAttachmentLinks(bucket, attachments, expiresAtMs)
      const teamId = await resolveTeamId()
      const summary =
        (typeof data.summary === 'string' && data.summary.trim()) ||
        'Problem report'
      const { ok, status, body } = await linearGraphql(
        `mutation IssueCreate($input: IssueCreateInput!) {
          issueCreate(input: $input) {
            success
            issue { id identifier }
          }
        }`,
        {
          input: {
            teamId,
            title: summary.slice(0, LINEAR_TITLE_MAX),
            description: buildIssueBody(data, uid, reportId, links),
          },
        },
      )
      const issue = body?.data?.issueCreate?.issue
      if (!ok || body?.errors || !issue?.identifier) {
        console.error(
          `problem-report: Linear issue creation failed (${status}):`,
          JSON.stringify(body?.errors ?? body).slice(0, 500),
        )
        throw new Error('linear_issue_failed')
      }
      await ref.update({
        ticketId: issue.identifier,
        ticketFiledAt: admin.firestore.FieldValue.serverTimestamp(),
        ticketClaimedAt: admin.firestore.FieldValue.delete(),
      })
      res.json({ ok: true, ticketId: issue.identifier })
    } catch (err) {
      console.error('problem-report: filing failed:', err?.message || err)
      // Best effort: release the lease so the client's retry can re-claim.
      // If this delete itself fails, the lease expires on its own in two
      // minutes.
      await ref
        .update({ ticketClaimedAt: admin.firestore.FieldValue.delete() })
        .catch(() => {})
      res.status(502).json({ error: 'ticket_filing_failed' })
    }
  }
}
