import test from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_IPA_KEY,
  readReviewIpa,
  saveReviewIpa,
} from "../src/reviewIpaPreference.ts";

test("new or unknown browser preference keeps the existing visible default", () => {
  assert.equal(readReviewIpa(null), true);
  for (const value of [null, "visible", "unexpected"])
    assert.equal(readReviewIpa({ getItem: () => value }), true);
  assert.equal(readReviewIpa({ getItem: () => "hidden" }), false);
});
test("only the browser preference is persisted and reused on the next mount", () => {
  const entries = new Map();
  const storage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
  assert.equal(saveReviewIpa(storage, false), true);
  assert.equal(readReviewIpa(storage), false);
  assert.deepEqual([...entries], [[REVIEW_IPA_KEY, "hidden"]]);
  assert.equal(saveReviewIpa(storage, true), true);
  assert.equal(readReviewIpa(storage), true);
});
test("blocked storage never crashes a learning page", () => {
  const blocked = {
    getItem: () => {
      throw Error("blocked");
    },
    setItem: () => {
      throw Error("blocked");
    },
  };
  assert.equal(readReviewIpa(blocked), true);
  assert.equal(saveReviewIpa(blocked, false), false);
});
