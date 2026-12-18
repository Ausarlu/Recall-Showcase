import test from "node:test";
import assert from "node:assert/strict";
import { filterStudyResults } from "../src/studyResults.ts";

test("result filters exclude unrevealed answers and distinguish unknown from wrong", () => {
  const questions = [
    { id: "draft", graded: false, result: "pending" },
    { id: "pending", graded: true, result: "pending" },
    { id: "unknown", graded: true, result: "unknown" },
    { id: "wrong", graded: true, result: "wrong" },
    { id: "unanswered", graded: true, result: "unanswered" },
  ];
  const before = structuredClone(questions);
  assert.deepEqual(
    filterStudyResults(questions, "all").map((q) => q.id),
    ["pending", "unknown", "wrong", "unanswered"],
  );
  assert.deepEqual(
    filterStudyResults(questions, "pending").map((q) => q.id),
    ["pending"],
  );
  assert.deepEqual(
    filterStudyResults(questions, "unknown").map((q) => q.id),
    ["unknown"],
  );
  assert.deepEqual(questions, before);
});

test("corrections use current effective results and empty filters retain no stale rows", () => {
  const original = {
    id: "answer",
    graded: true,
    result: "pending",
    original_result: "pending",
  };
  assert.equal(filterStudyResults([original], "pending").length, 1);
  const corrected = { ...original, result: "correct" };
  assert.equal(filterStudyResults([corrected], "pending").length, 0);
  assert.equal(filterStudyResults([corrected], "all").length, 1);
  assert.deepEqual(filterStudyResults([], "unknown"), []);
});
