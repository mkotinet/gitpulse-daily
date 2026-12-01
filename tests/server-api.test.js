import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAppServer } from "../src/server.js";

test("enforces collector auth, no-cache headers, and feedback persistence", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-srv-"));
  const { server } = await createAppServer({
    dataDir: tmp,
    collectorSecret: "test-secret-123",
    adminPin: "admin-pin-456",
    enableScheduler: false,
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const hRes = await fetch(`${base}/api/healthz`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.ok, true);

    const vRes = await fetch(`${base}/api/version`);
    assert.equal(vRes.status, 200);
    assert.match(vRes.headers.get("cache-control") || "", /no-store/);
    assert.match(vRes.headers.get("content-security-policy") || "", /script-src 'self'/);

    const unauth = await fetch(`${base}/api/collector/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: "2026-12-02", items: [] }),
    });
    assert.equal(unauth.status, 401);

    const ingestOk = await fetch(`${base}/api/collector/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-secret-123",
      },
      body: JSON.stringify({
        date: "2026-12-02",
        items: [
          {
            fullName: "mkotinet/homelab-tool",
            htmlUrl: "https://github.com/mkotinet/homelab-tool",
            stars: 2100,
            language: "TypeScript",
            category: "홈랩·NAS 관리·포털",
            trackType: "nas-match",
            aiScore: 93,
            summaryKo: "NAS 도커 통합 관리 툴",
            fitReasonKo: "DS1019+ 성향 일치",
            screenshotBase64: Buffer.from("RIFFwebp").toString("base64"),
            screenshotExt: "webp",
          },
        ],
      }),
    });
    assert.equal(ingestOk.status, 200);

    const pubUnauth = await fetch(`${base}/api/admin/run-now`, { method: "POST" });
    assert.equal(pubUnauth.status, 401);

    const fbRes = await fetch(`${base}/api/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName: "mkotinet/homelab-tool", vote: "up", note: "좋음" }),
    });
    assert.equal(fbRes.status, 200);
    const fbJson = await fbRes.json();
    assert.equal(fbJson.feedback["mkotinet/homelab-tool"].vote, "up");

    const archRes = await fetch(`${base}/api/archive/search?q=${encodeURIComponent("도커")}`);
    assert.equal(archRes.status, 200);
    const archJson = await archRes.json();
    assert.equal(archJson.total, 1);
    assert.equal(archJson.items[0].fullName, "mkotinet/homelab-tool");

    const pruneUnauth = await fetch(`${base}/api/admin/prune-snapshots`, { method: "POST" });
    assert.equal(pruneUnauth.status, 401);

    const idxRes = await fetch(`${base}/`);
    assert.equal(idxRes.status, 200);
    const html = await idxRes.text();
    assert.match(html, /<meta name="app-version" content="1\.1\.0"/);
    assert.match(html, /id="modalWhatsNew"/);
    assert.match(html, /id="modalSummary"/);
    assert.match(html, /id="btnToggleTopbar"/);
    assert.match(html, /id="btnFullscreen"/);
    assert.equal(/\bon(click|change|input|submit)=/i.test(html), false);

    const mfRes = await fetch(`${base}/manifest.json`);
    assert.equal(mfRes.status, 200);
    assert.match(mfRes.headers.get("cache-control") || "", /no-store/);
    const mf = await mfRes.json();
    assert.equal(mf.start_url, "/?pwa=1");

    const swRes = await fetch(`${base}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get("service-worker-allowed"), "/");
    const swText = await swRes.text();
    assert.match(swText, /gitpulse-v1\.1\.0/);

    const appJsRes = await fetch(`${base}/static/app.js`);
    assert.equal(appJsRes.status, 200);
    const appJs = await appJsRes.text();
    assert.equal(/\bon(click|change|input|submit)=/i.test(appJs), false);
    assert.match(appJs, /APP_VERSION\s*=\s*"1\.1\.0"/);
  } finally {
    server.close();
  }
});
