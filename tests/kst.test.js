import test from "node:test";
import assert from "node:assert/strict";
import { getKSTDateString, getKSTTimeParts, getTargetEditionDateKST } from "../src/lib/kst.js";

test("KST date never drifts to UTC before 09:00 KST", () => {
  const kst0005 = new Date("2026-12-01T15:05:00.000Z"); // 2026-12-02 00:05 KST
  assert.equal(getKSTDateString(kst0005), "2026-12-02");
  assert.deepEqual(getKSTTimeParts(kst0005), {
    date: "2026-12-02",
    hour: 0,
    minute: 5,
    second: 0,
  });
});

test("23:40 KST pre-collection targets upcoming 00:00 KST edition date", () => {
  const kst2340 = new Date("2026-12-01T14:40:00.000Z"); // 2026-12-01 23:40 KST
  assert.equal(getTargetEditionDateKST(kst2340), "2026-12-02");

  const kst0001 = new Date("2026-12-01T15:01:00.000Z"); // 2026-12-02 00:01 KST
  assert.equal(getTargetEditionDateKST(kst0001), "2026-12-02");
});
