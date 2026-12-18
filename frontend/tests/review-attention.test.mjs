import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(new URL("../src/reviewAttention.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { reviewAttention } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const q = (extra = {}) => ({
  id: "q",
  word_id: "word",
  dimension: "A",
  status: "submitted",
  graded: true,
  result: "pending",
  submitted_at: "2026-11-04T10:00:00+08:00",
  ...extra,
});
test("saved unknown awaiting group grading is not another pending answer", () => {
  const r = reviewAttention(
    [
      { id: "old", questions: [q()] },
      {
        id: "active",
        questions: [
          q({
            id: "q2",
            graded: false,
            result: undefined,
            submitted_at: "2026-11-04T11:00:00+08:00",
          }),
        ],
      },
    ],
    ["word"],
  );
  assert.equal(r.awaitingGrade.length, 1);
  assert.equal(r.pending.length, 0);
});
test("latest effective result suppresses older pending and non-due words never show attention", () => {
  const sessions = [
    {
      id: "s",
      questions: [
        q(),
        q({
          id: "q2",
          result: "unknown",
          submitted_at: "2026-11-04T11:00:00+08:00",
        }),
      ],
    },
  ];
  assert.deepEqual(reviewAttention(sessions, ["word"]), {
    awaitingGrade: [],
    pending: [],
  });
  assert.deepEqual(reviewAttention([{ id: "s", questions: [q()] }], []), {
    awaitingGrade: [],
    pending: [],
  });
});
test("pending is unique by stable ID, A-only, and links to its actual session", () => {
  const sessions = [
    {
      id: "s",
      questions: [
        q(),
        q({ id: "q2", event_order: 2 }),
        q({ word_id: "other", dimension: "B" }),
      ],
    },
  ];
  const before = JSON.stringify(sessions);
  const r = reviewAttention(sessions, ["word", "other"]);
  assert.equal(r.pending.length, 1);
  assert.equal(r.pending[0].id, "q2");
  assert.equal(r.pending[0].session_id, "s");
  assert.equal(JSON.stringify(sessions), before);
});

test("practice does not resolve a pending due review or claim it updates scheduling", () => {
  const r = reviewAttention(
    [
      {
        id: "s",
        questions: [
          q(),
          q({
            id: "practice",
            kind: "practice",
            result: "correct",
            submitted_at: "2026-11-04T12:00:00+08:00",
          }),
        ],
      },
    ],
    ["word"],
  );
  assert.equal(r.pending.length, 1);
  assert.equal(r.pending[0].id, "q");
});
