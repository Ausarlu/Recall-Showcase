import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(new URL("../src/historyGroups.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { groupHistory, historyDay } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

test("repeated attempts group by stable word ID across dates and dimensions without losing corrections", () => {
  const rows = [
    {
      id: "q1",
      word_id: "w1",
      word: "word",
      dimension: "A",
      submitted_at: "2026-11-01T09:00:00+08:00",
      result: "pending",
      corrections: [{ id: "c1" }],
    },
    {
      id: "q2",
      word_id: "w2",
      word: "word",
      dimension: "A",
      submitted_at: "2026-11-01T10:00:00+08:00",
    },
    {
      id: "q3",
      word_id: "w1",
      word: "word",
      dimension: "B",
      submitted_at: "2026-11-01T11:00:00+08:00",
      result: "correct",
    },
  ];
  const before = JSON.stringify(rows);
  const groups = groupHistory(rows);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].latest.id, "q3");
  assert.deepEqual(
    groups[0].records.map((r) => r.id),
    ["q3", "q1"],
  );
  assert.deepEqual(groups[0].records[1].corrections, [{ id: "c1" }]);
  assert.equal(JSON.stringify(rows), before);
});

test("filter attempts first so an older pending attempt remains discoverable and distinct from latest result", () => {
  const rows = [
    { id: "old", word_id: "w", day: "2026-10-31", result: "pending" },
    { id: "new", word_id: "w", day: "2026-11-01", result: "correct" },
  ];
  assert.equal(
    groupHistory(rows.filter((r) => r.result === "pending"))[0].latest.id,
    "old",
  );
  assert.equal(
    groupHistory(
      rows.filter((r) => historyDay(r, "Asia/Shanghai") === "2026-11-01"),
    )[0].records.length,
    1,
  );
  assert.equal(groupHistory([]).length, 0);
});

test("unrevealed questions never merge by placeholder spelling or acquire another word's card identity", () => {
  const groups = groupHistory([
    { id: "a", word: "待批改听音题" },
    { id: "b", word: "待批改听音题" },
    { id: "c", ipa_word_id: "visible-a", word: "known" },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups.filter((g) => g.wordId === null).length, 2);
  assert.equal(groups.find((g) => g.wordId).wordId, "visible-a");
});

test("chronological ordering uses timestamp offsets and causal order for ties", () => {
  const rows = [
    {
      id: "a",
      word_id: "a",
      submitted_at: "2026-11-01T09:00:00+08:00",
      event_order: 3,
    },
    {
      id: "b",
      word_id: "b",
      submitted_at: "2026-11-01T00:00:00Z",
      event_order: 4,
    },
    {
      id: "c",
      word_id: "c",
      submitted_at: "2026-11-01T01:00:00Z",
      event_order: 5,
    },
  ];
  assert.deepEqual(
    groupHistory(rows).map((g) => g.latest.id),
    ["c", "a", "b"],
  );
});

test("today follows original answer day; undated drafts use the configured local calendar", () => {
  assert.equal(
    historyDay(
      { day: "2026-10-31", submitted_at: "2026-11-01T01:00:00+08:00" },
      "Asia/Shanghai",
    ),
    "2026-10-31",
  );
  assert.equal(
    historyDay({ created_at: "2026-10-31T17:00:00Z" }, "Asia/Shanghai"),
    "2026-11-01",
  );
  assert.equal(historyDay({ created_at: "bad" }, "Asia/Shanghai"), "");
});
