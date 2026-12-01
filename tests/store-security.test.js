import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/lib/store.js";

test("rejects path traversal and oversized snapshot buffers", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-store-"));
  const store = createStore(tmp);

  await assert.rejects(
    () => store.saveSnapshotImage("2026-12-02", "../../etc/passwd", "webp", Buffer.from("x")),
    /Invalid repo slug/i
  );
  assert.equal(store.resolveSafeSnapshotPath("/snapshots/../secret.txt"), null);
  assert.equal(store.resolveSafeSnapshotPath("/snapshots/2026-12-02/../../etc/passwd"), null);

  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
  await assert.rejects(
    () => store.saveSnapshotImage("2026-12-02", "owner/repo", "webp", oversized),
    /Image exceeds/i
  );
});

test("persists edition atomically and stores feedback", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-store-"));
  const store = createStore(tmp);
  const rel = await store.saveSnapshotImage("2026-12-02", "mkotinet/demo", "webp", Buffer.from("RIFFdemo"));
  assert.equal(rel, "/snapshots/2026-12-02/mkotinet__demo.webp");

  const resolved = store.resolveSafeSnapshotPath(rel);
  assert.ok(resolved && resolved.endsWith(path.join("snapshots", "2026-12-02", "mkotinet__demo.webp")));

  await store.saveEdition("2026-12-02", { date: "2026-12-02", status: "published", items: [] });
  const loaded = await store.getEdition("2026-12-02");
  assert.equal(loaded.status, "published");

  const dates = await store.listEditionDates();
  assert.deepEqual(dates, ["2026-12-02"]);

  const fb = await store.recordFeedback("mkotinet/demo", "up", "DS1019+ 도입 후보");
  assert.equal(fb["mkotinet/demo"].vote, "up");
  assert.equal(fb["mkotinet/demo"].note, "DS1019+ 도입 후보");
});
