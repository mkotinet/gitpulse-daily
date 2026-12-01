import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/lib/store.js";
import { createSnapshotService } from "../src/lib/snapshot-service.js";
import { evaluateTick } from "../src/lib/scheduler.js";

test("skips NAS API fallback when Mac ego-browser edition already exists", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-svc-"));
  const store = createStore(tmp);
  let fallbackCalled = false;

  const svc = createSnapshotService({
    store,
    githubClient: {
      fetchTrendingCandidates: async () => {
        fallbackCalled = true;
        return [];
      },
      fetchOgPreview: async () => Buffer.from("og"),
    },
    curator: async () => [],
  });

  await svc.ingestMacSnapshot({
    date: "2026-12-02",
    items: [
      {
        fullName: "owner/app",
        htmlUrl: "https://github.com/owner/app",
        stars: 3200,
        language: "TypeScript",
        summaryKo: "도커 기반 문서 뷰어",
        fitReasonKo: "DS1019+ 엔지니어링 카테고리 일치",
        category: "엔지니어링·도면·문서",
        trackType: "nas-match",
        aiScore: 92,
        screenshotBase64: Buffer.from("RIFFwebp").toString("base64"),
        screenshotExt: "webp",
      },
    ],
  });

  const res = await svc.runFallbackIfMissing("2026-12-02");
  assert.equal(res.action, "skipped");
  assert.equal(fallbackCalled, false);
  assert.equal(res.edition.items[0].snapshotSource, "ego-browser");
});

test("upgrades og-fallback item to ego-browser screenshot on lazy backfill", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-backfill-"));
  const store = createStore(tmp);

  const svc = createSnapshotService({
    store,
    githubClient: {
      fetchTrendingCandidates: async () => [
        {
          fullName: "owner/nas-tool",
          htmlUrl: "https://github.com/owner/nas-tool",
          stars: 1500,
          language: "Go",
          description: "Docker monitor",
          topics: ["docker"],
        },
      ],
      fetchOgPreview: async () => Buffer.from("PNG_OG_FALLBACK"),
    },
    curator: async (candidates) =>
      candidates.map((c) => ({
        ...c,
        category: "자동화·워크플로우·모니터링",
        trackType: "nas-match",
        aiScore: 88,
        summaryKo: "도커 모니터링",
        fitReasonKo: "성향 일치",
        deployHint: "docker-compose",
        curatorMode: "heuristic-fallback",
      })),
  });

  const fb = await svc.runFallbackIfMissing("2026-12-02");
  assert.equal(fb.action, "generated");
  assert.equal(fb.edition.items[0].snapshotSource, "nas-api-fallback");

  const pending = await svc.getPendingScreenshots("2026-12-02");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].fullName, "owner/nas-tool");

  const upgraded = await svc.ingestMacSnapshot({
    date: "2026-12-02",
    backfillOnly: true,
    items: [
      {
        fullName: "owner/nas-tool",
        htmlUrl: "https://github.com/owner/nas-tool",
        screenshotBase64: Buffer.from("REAL_EGO_WEBP").toString("base64"),
        screenshotExt: "webp",
      },
    ],
  });

  assert.equal(upgraded.items[0].snapshotSource, "ego-browser");
  assert.equal((await svc.getPendingScreenshots("2026-12-02")).length, 0);
});

test("scheduler triggers 23:55 fallback and 00:00 publish once per KST minute", async () => {
  const calls = [];
  const fakeSvc = {
    runFallbackIfMissing: async (d) => calls.push(`fallback:${d}`),
    publishEdition: async (d) => calls.push(`publish:${d}`),
  };
  const state = { lastFallbackDate: "", lastPublishDate: "" };

  await evaluateTick(new Date("2026-12-01T14:55:10.000Z"), fakeSvc, state); // 23:55 KST
  await evaluateTick(new Date("2026-12-01T14:55:40.000Z"), fakeSvc, state); // duplicate same day
  await evaluateTick(new Date("2026-12-01T15:00:05.000Z"), fakeSvc, state); // 00:00 KST

  assert.deepEqual(calls, ["fallback:2026-12-02", "publish:2026-12-02"]);
});

test("publishEdition automatically prunes previous days' snapshot images to save disk space", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-autoprun-"));
  const store = createStore(tmp);

  const oldImg = await store.saveSnapshotImage("2026-12-01", "owner/old", "webp", Buffer.from("OLD_BYTES"));
  await store.saveEdition("2026-12-01", {
    date: "2026-12-01",
    status: "published",
    items: [{ fullName: "owner/old", summaryKo: "기존 추천", snapshotUrl: oldImg, snapshotSource: "ego-browser" }],
  });

  const svc = createSnapshotService({
    store,
    githubClient: {
      fetchTrendingCandidates: async () => [{ fullName: "owner/new", htmlUrl: "https://github.com/owner/new", stars: 900 }],
      fetchOgPreview: async () => Buffer.from("NEW_OG"),
    },
    curator: async (c) => c.map((x) => ({ ...x, category: "홈랩·NAS 관리·포털", trackType: "nas-match", aiScore: 90 })),
  });

  await svc.publishEdition("2026-12-02");
  await assert.rejects(() => fs.access(store.resolveSafeSnapshotPath(oldImg)));
  const oldEd = await store.getEdition("2026-12-01");
  assert.equal(oldEd.items[0].fullName, "owner/old");
  assert.equal(oldEd.items[0].snapshotPruned, true);
});
