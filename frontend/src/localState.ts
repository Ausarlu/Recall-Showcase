type Row = Record<string, any>;

export function mergeWords(words: Row[], patches: Row[], contentOnly = false) {
  const updates = new Map(patches.map((word) => [word.id, word]));
  const existing = new Set(words.map((word) => word.id));
  return [
    ...words.map((word) => {
      const patch = updates.get(word.id);
      return patch ? (contentOnly ? { ...word, ...patch } : patch) : word;
    }),
    ...patches.filter((word) => !existing.has(word.id)),
  ];
}

export function mergeSession(boot: Row, next: Row) {
  const patches = next.projection_pending
    ? []
    : (Object.values(next.word_projections || {}) as Row[]);
  return {
    ...boot,
    settings: next.course_tiers
      ? {
          ...boot.settings,
          study_plan: { tiers: next.course_tiers, count: next.requested },
        }
      : boot.settings,
    active:
      next.status === "ended"
        ? boot.active?.id === next.id
          ? null
          : boot.active
        : next,
    sessions: boot.sessions.some((row: Row) => row.id === next.id)
      ? boot.sessions.map((row: Row) => (row.id === next.id ? next : row))
      : [...boot.sessions, next],
    words: mergeWords(boot.words, patches),
  };
}
