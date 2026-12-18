import test from "node:test";
import assert from "node:assert/strict";
import { mergeWords, mergeSession } from "../src/localState.ts";

test("canonical patches remove stale answer search and support newly added words", () => {
  const old = [
    { id: "a", search_meanings: ["秘密"], A: { level: 4 } },
    { id: "b" },
  ];
  const patch = [{ id: "a", can_card: false, A: { level: 1 } }, { id: "new" }];
  assert.deepEqual(mergeWords(old, patch), [patch[0], old[1], patch[1]]);
  assert.deepEqual(old[0].search_meanings, ["秘密"]);
  assert.equal(
    mergeWords(old, [{ id: "a", personal_ipa: "/test/" }], true)[0].A.level,
    4,
  );
});

test("session updates replace one group, preserve others and use server projections", () => {
  const boot = {
    settings: { timezone: "Asia/Shanghai" },
    active: null,
    words: [{ id: "w", search_meanings: ["old"] }],
    sessions: [{ id: "other" }],
  };
  const n = {
    id: "new",
    status: "active",
    course_tiers: [1, 3],
    requested: 10,
    word_projections: { w: { id: "w", can_card: false, search_meanings: [] } },
  };
  const updated = mergeSession(boot, n);
  assert.equal(updated.active, n);
  assert.equal(updated.sessions[0], boot.sessions[0]);
  assert.deepEqual(updated.words[0].search_meanings, []);
  assert.deepEqual(updated.settings.study_plan, { tiers: [1, 3], count: 10 });
  assert.equal(mergeSession(updated, { ...n, status: "ended" }).active, null);
  assert.equal(mergeSession(updated, n).sessions.length, 2);
});

test("reading an ended group preserves another active group; pending projections preserve current words", () => {
  const active = { id: "running", status: "active" };
  const boot = {
    settings: {},
    words: [{ id: "w", can_card: false }],
    sessions: [active],
    active,
  };
  const next = {
    id: "old",
    status: "ended",
    projection_pending: true,
    word_projections: { w: { A: { level: 4 } } },
  };
  assert.equal(mergeSession(boot, next).active, active);
  assert.deepEqual(mergeSession(boot, next).words, boot.words);
});
