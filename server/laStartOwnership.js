export async function upsertInstallationToken(db, path, data) {
  const ref = db.doc(path)
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(ref)
    if (existing.exists && existing.data()?.uid !== data.uid) return false

    transaction.set(ref, data, { merge: true })
    return true
  })
}
