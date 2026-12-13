export function clearReviewReminder(id) {
  if (typeof window === 'undefined') return
  try {
    localStorage.removeItem('journal_reminder_' + id)
  } catch (e) {
    // ignore
  }
}

export async function saveSelfReview(supabase, table, idColumn, id, text) {
  const reviewedAt = new Date().toISOString()
  try {
    const { error } = await supabase
      .from(table)
      .update({ journal_notes: text, journal_reviewed_at: reviewedAt })
      .eq(idColumn, id)
    if (error) return { error, fields: null }
    clearReviewReminder(id)
    return { error: null, fields: { journal_notes: text, journal_reviewed_at: reviewedAt } }
  } catch (caughtError) {
    return { error: caughtError, fields: null }
  }
}
