import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(
  readFileSync(new URL("../src/pagination.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext } },
).outputText;
const { paginate } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const rows = Array.from({ length: 126 }, (_, id) => ({ id }));
test("pagination preserves filtered total and handles boundaries without mutating input", () => {
  const snapshot = JSON.stringify(rows);
  for (const size of [20, 50, 100]) {
    const first = paginate(rows, 1, size);
    assert.equal(first.items.length, size);
    assert.equal(first.total, 126);
    assert.equal(first.first, 1);
    const last = paginate(rows, 999, size);
    assert.equal(last.last, 126);
    assert.equal(last.page, last.pages);
    assert.equal(last.items.at(-1).id, 125);
  }
  assert.equal(JSON.stringify(rows), snapshot);
  assert.equal(paginate(rows, 2, 50).first, 51);
  const filtered = paginate(
    rows.filter((w) => w.id < 3),
    3,
    50,
  );
  assert.equal(filtered.page, 1);
  assert.equal(filtered.total, 3);
  assert.equal(filtered.items.length, 3);
  const empty = paginate([], 99, 50);
  assert.equal(empty.first, 0);
  assert.equal(empty.last, 0);
  assert.equal(empty.pages, 1);
  assert.equal(empty.page, 1);
});
