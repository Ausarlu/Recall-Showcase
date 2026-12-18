type Row = Record<string, any>;

// Classify only the latest A attempt for each currently due word. Older pending
// answers must not obscure a newer effective result or a newly submitted group.
export function reviewAttention(sessions: Row[], dueIds: string[]) {
  const due = new Set(dueIds);
  const latest = new Map<string, Row>();
  for (const session of sessions) {
    for (const q of session.questions || []) {
      const id = q.word_id || q.ipa_word_id;
      if (q.dimension !== "A" || q.kind === "practice" || !due.has(id))
        continue;
      const candidate = { ...q, session_id: session.id };
      const before = latest.get(id);
      const at = (row: Row) =>
        Date.parse(row.submitted_at || row.created_at || "") || 0;
      if (
        !before ||
        at(candidate) > at(before) ||
        (at(candidate) === at(before) &&
          (candidate.event_order || 0) >= (before.event_order || 0))
      )
        latest.set(id, candidate);
    }
  }
  const values = [...latest.values()];
  return {
    awaitingGrade: values.filter((q) => q.status === "submitted" && !q.graded),
    pending: values.filter((q) => q.graded && q.result === "pending"),
  };
}
