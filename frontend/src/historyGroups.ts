type Row = Record<string, any>;

export function formatHistoryTime(value?: string | null): string {
  if (!value) return "—";
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(value.trim());
  if (match) return `${match[1]} ${match[2]}`;
  return value;
}

export function historyDay(row: Row, timezone: string): string {
  if (row.day) return row.day;
  const value = row.submitted_at || row.at || row.created_at;
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
    new Date(value),
  );
}

// Filter attempts before grouping. Stable IDs keep homographs distinct; unrevealed
// questions without an identity stay separate rather than grouping placeholder text.
export function groupHistory(rows: Row[]) {
  const groups = new Map<
    string,
    { key: string; wordId: string | null; records: Row[]; latest: Row }
  >();
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const at = (r: Row) =>
        Date.parse(r.submitted_at || r.at || r.created_at || "") || 0;
      return (
        at(b.row) - at(a.row) ||
        (b.row.event_order || 0) - (a.row.event_order || 0) ||
        b.index - a.index
      );
    });
  for (const { row } of ordered) {
    const wordId = row.word_id || row.ipa_word_id || null;
    const key = wordId ? `word:${wordId}` : `question:${row.id}`;
    const existing = groups.get(key);
    if (existing) existing.records.push(row);
    else groups.set(key, { key, wordId, records: [row], latest: row });
  }
  return [...groups.values()];
}
