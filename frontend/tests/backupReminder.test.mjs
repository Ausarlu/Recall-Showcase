import test from "node:test";
import assert from "node:assert/strict";
import { backupReminder } from "../src/backupReminder.ts";

const now = new Date("2026-10-27T10:00:00+08:00");

test("no or invalid generated date asks for a backup without claiming success", () => {
  for (const value of [undefined, null, "", "not-a-date"]) {
    const result = backupReminder(value, "Asia/Shanghai", now);
    assert.equal(result.lastDay, null);
    assert.equal(result.days, null);
    assert.equal(result.remind, true);
  }
});

test("six days does not trigger the seven-day reminder; exactly seven does", () => {
  assert.equal(
    backupReminder("2026-10-21T09:00:00+08:00", "Asia/Shanghai", now).remind,
    false,
  );
  const due = backupReminder("2026-10-20T23:59:59+08:00", "Asia/Shanghai", now);
  assert.equal(due.days, 7);
  assert.equal(due.remind, true);
});

test("local midnight triggers the next calendar day rather than waiting 168 hours", () => {
  const result = backupReminder(
    "2026-10-20T23:59:59+08:00",
    "Asia/Shanghai",
    new Date("2026-10-27T00:00:01+08:00"),
  );
  assert.equal(result.days, 7);
  assert.equal(result.remind, true);
});

test("spring DST uses seven local calendar days despite fewer elapsed hours", () => {
  const result = backupReminder(
    "2026-03-06T23:30:00-05:00",
    "America/New_York",
    new Date("2026-03-13T00:01:00-04:00"),
  );
  assert.equal(result.days, 7);
  assert.equal(result.remind, true);
});

test("timestamp offsets do not override the selected timezone", () => {
  const stamp = "2026-10-20T16:30:00Z";
  const instant = new Date("2026-10-27T18:00:00+08:00");
  assert.equal(backupReminder(stamp, "Asia/Shanghai", instant).days, 6);
  assert.equal(backupReminder(stamp, "America/Los_Angeles", instant).days, 7);
});

test("leap-day and year boundaries remain calendar-day calculations", () => {
  assert.equal(
    backupReminder(
      "2028-02-29T22:00:00+08:00",
      "Asia/Shanghai",
      new Date("2028-03-07T00:01:00+08:00"),
    ).days,
    7,
  );
  assert.equal(
    backupReminder(
      "2026-12-28T22:00:00+08:00",
      "Asia/Shanghai",
      new Date("2027-01-04T00:01:00+08:00"),
    ).days,
    7,
  );
});

test("a future date after clock changes cannot indefinitely suppress reminders", () => {
  const result = backupReminder(
    "2026-11-01T10:00:00+08:00",
    "Asia/Shanghai",
    now,
  );
  assert.equal(result.future, true);
  assert.equal(result.remind, true);
});
