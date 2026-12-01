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

test("prunes old snapshot images while keeping searchable daily archive list", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-prune-"));
  const store = createStore(tmp);

  const img1 = await store.saveSnapshotImage("2026-11-30", "owner/old-app", "webp", Buffer.from("OLD_IMG"));
  const img2 = await store.saveSnapshotImage("2026-12-01", "owner/new-app", "webp", Buffer.from("NEW_IMG"));

  await store.saveEdition("2026-11-30", {
    date: "2026-11-30",
    status: "published",
    items: [
      {
        fullName: "owner/old-app",
        category: "홈랩·NAS 관리·포털",
        trackType: "nas-match",
        stars: 1200,
        summaryKo: "시놀로지 도커 백업 도구",
        features: ["자동 백업", "웹 UI"],
        usageSteps: ["docker compose up -d"],
        snapshotUrl: img1,
        snapshotSource: "ego-browser",
      },
    ],
  });

  await store.saveEdition("2026-12-01", {
    date: "2026-12-01",
    status: "published",
    items: [
      {
        fullName: "owner/new-app",
        category: "유튜브 추천 깃허브",
        trackType: "youtube-pick",
        stars: 5400,
        summaryKo: "유튜브에서 소개된 셀프호스팅 앱",
        features: ["경량 서버"],
        usageSteps: ["npm start"],
        snapshotUrl: img2,
        snapshotSource: "ego-browser",
      },
    ],
  });

  const pruneResult = await store.pruneOldSnapshots(["2026-12-01"]);
  assert.equal(pruneResult.removedDates.includes("2026-11-30"), true);
  assert.equal(store.resolveSafeSnapshotPath(img1) !== null, true);
  await assert.rejects(() => fs.access(store.resolveSafeSnapshotPath(img1)));
  await assert.doesNotReject(() => fs.access(store.resolveSafeSnapshotPath(img2)));

  const oldEditionAfter = await store.getEdition("2026-11-30");
  assert.equal(oldEditionAfter.items[0].fullName, "owner/old-app");
  assert.equal(oldEditionAfter.items[0].snapshotUrl, "");
  assert.equal(oldEditionAfter.items[0].snapshotPruned, true);

  const searchHits = await store.searchArchive({ q: "백업" });
  assert.equal(searchHits.total, 1);
  assert.equal(searchHits.items[0].fullName, "owner/old-app");
  assert.equal(searchHits.items[0].date, "2026-11-30");

  const ytHits = await store.searchArchive({ track: "youtube-pick" });
  assert.equal(ytHits.total, 1);
  assert.equal(ytHits.items[0].fullName, "owner/new-app");
});
