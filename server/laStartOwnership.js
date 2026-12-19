export async function upsertInstallationToken(db, path, data) {
  const ref = db.doc(path)
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref)
    if (existing.exists && existing.data()?.uid !== data.uid) return false

    transaction.set(ref, data, { merge: true })
    return true
  })
}

export async function upsertInstallationTokenUnlessDeleting(
  db,
  path,
  deletionTombstoneRef,
  data,
) {
  const ref = db.doc(path)
  return db.runTransaction(async (transaction) => {
    const tombstone = await transaction.get(deletionTombstoneRef)
    if (tombstone.exists) return 'account_deleting'
    const existing = await transaction.get(ref)
    if (existing.exists && existing.data()?.uid !== data.uid) return 'forbidden'

    transaction.set(ref, data, { merge: true })
    return 'stored'
  })
}

