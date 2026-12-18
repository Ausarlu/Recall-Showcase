import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(new URL("../src/wordFilters.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext } },
).outputText;
const { filterWords, masteryOptions } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const rows = [
  {
    word: "approach",
    A: { level: 1, due: "2026-10-30" },
    a_activity: { learned: true, tested: true },
  },
  {
    word: "application",
    A: { level: 2, due: "2026-11-01" },
    a_activity: { learned: true, tested: true },
  },
  {
    word: "maintain",
    A: { level: 3, due: "2026-10-31" },
    a_activity: { learned: true, tested: true },
  },
  {
    word: "apple",
    A: { level: 4, due: "2026-10-30" },
    a_activity: { learned: true, tested: true },
    historicalWrong: true,
  },
  {
    word: "practice",
    A: { level: null },
    a_activity: { learned: true, tested: false },
  },
  {
    word: "unseen",
    A: { level: null },
    a_activity: { learned: false, tested: false },
  },
  {
    word: "planned",
    A: { level: null, due: "2026-10-30" },
    a_activity: { learned: false, tested: false },
  },
];
const defaults = {
  search: "",
  mastery: "all",
  onlyDue: false,
  today: "2026-10-31",
};
const names = (changes = {}, data = rows) =>
  filterWords(data, { ...defaults, ...changes }).map((w) => w.word);
test("all eight options use current A level, keeping untested separate", () => {
  assert.equal(masteryOptions.length, 8);
  assert.equal(names().length, 7);
  assert.deepEqual(names({ mastery: "learned" }), [
    "approach",
    "application",
    "maintain",
    "apple",
    "practice",
  ]);
  assert.deepEqual(names({ mastery: "untested" }), [
    "practice",
    "unseen",
    "planned",
  ]);
  assert.deepEqual(names({ mastery: "not-mastered" }), [
    "approach",
    "application",
  ]);
  for (let level = 1; level <= 4; level++)
    assert.deepEqual(names({ mastery: String(level) }), [rows[level - 1].word]);
});
test("history does not override current mastery; refreshed correction state is used", () => {
  assert.ok(!names({ mastery: "not-mastered" }).includes("apple"));
  const updated = rows.map((w) =>
    w.word === "approach" ? { ...w, A: { ...w.A, level: 4 } } : w,
  );
  assert.deepEqual(names({ mastery: "1" }, updated), []);
  assert.deepEqual(names({ mastery: "4" }, updated), ["approach", "apple"]);
});
test("search, mastery and due form an intersection and retain independent inputs", () => {
  const options = {
    ...defaults,
    search: "APP",
    mastery: "not-mastered",
    onlyDue: true,
  };
  assert.deepEqual(
    filterWords(rows, options).map((w) => w.word),
    ["approach"],
  );
  assert.equal(options.search, "APP");
  assert.equal(options.mastery, "not-mastered");
  assert.deepEqual(names({ mastery: "not-mastered", search: "" }), [
    "approach",
    "application",
  ]);
  assert.deepEqual(names({ mastery: "4", search: "APP" }), ["apple"]);
  assert.deepEqual(names({ onlyDue: true }), [
    "approach",
    "maintain",
    "apple",
    "planned",
  ]);
  assert.equal(names({ search: "no-match" }).length, 0);
});
test("read-only filtering leaves objects and order unchanged and handles old projections", () => {
  const before = JSON.stringify(rows);
  names({ mastery: "1" });
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(
    names({ mastery: "learned" }, [{ word: "old", A: { level: 2 } }]),
    ["old"],
  );
  assert.deepEqual(
    names({ mastery: "untested" }, [{ word: "old", A: { level: null } }]),
    ["old"],
  );
});

test("exact, prefix and substring matches lead typo suggestions", () => {
  const data = ["mapple", "pineapple", "apples", "apple"].map((word) => ({
    word,
  }));
  assert.deepEqual(names({ search: "  ＡＰＰＬＥ " }, data), [
    "apple",
    "apples",
    "mapple",
    "pineapple",
  ]);
  assert.deepEqual(names({ search: "appel" }, data), ["apple"]);
  assert.deepEqual(names({ search: "appl*" }, data).slice(0, 2), [
    "apples",
    "apple",
  ]);
});

test("Chinese keywords match approved meanings and remain intersected with filters", () => {
  const data = [
    { word: "schedule", search_meanings: ["日程表", "安排"], A: { level: 2 } },
    { word: "plan", search_meanings: ["日程安排"], A: { level: 4 } },
    { word: "calendar" },
  ];
  assert.deepEqual(names({ search: "日程表" }, data), ["schedule"]);
  assert.deepEqual(names({ search: "日程　安排", mastery: "2" }, data), [
    "schedule",
  ]);
  assert.deepEqual(names({ search: "日程", mastery: "untested" }, data), []);
});
