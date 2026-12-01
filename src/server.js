import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getKSTDateString, getTargetEditionDateKST } from "./lib/kst.js";
import { createStore } from "./lib/store.js";
import { DEFAULT_PREFERENCES } from "./lib/profile.js";
import { curateRepositories } from "./lib/gemini-curator.js";
import { createGitHubClient } from "./lib/github-client.js";
import { createSnapshotService } from "./lib/snapshot-service.js";
import { startScheduler } from "./lib/scheduler.js";
import { createAuthManager, getClientMeta } from "./lib/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://opengraph.githubassets.com; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error("Payload too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON body");
    err.statusCode = 400;
    throw err;
  }
}

async function readVersionMeta() {
  const raw = await fs.readFile(path.join(PROJECT_ROOT, "version.json"), "utf8");
  return JSON.parse(raw);
}

/**
 * Create the GitPulse Daily HTTP server and domain services.
 */
export async function createAppServer(options = {}) {
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? path.join(PROJECT_ROOT, "data");
  const collectorSecret = options.collectorSecret ?? process.env.COLLECTOR_SECRET ?? "dev-collector-secret";
  const adminPin = options.adminPin ?? process.env.ADMIN_PIN ?? "danmin2026";
  const enableScheduler = options.enableScheduler ?? true;

  const store = createStore(dataDir);
  const existingPrefs = await store.getPreferences();
  if (!existingPrefs) {
    await store.savePreferences(DEFAULT_PREFERENCES);
  } else {
    const existingIds = new Set((existingPrefs.tracks || []).map((t) => t.id));
    const missingTracks = DEFAULT_PREFERENCES.tracks.filter((t) => !existingIds.has(t.id));
    if (missingTracks.length > 0 || !existingPrefs.perCategoryCount) {
      await store.savePreferences({
        ...DEFAULT_PREFERENCES,
        ...existingPrefs,
        perCategoryCount: existingPrefs.perCategoryCount || DEFAULT_PREFERENCES.perCategoryCount,
        maxItemsPerDay: Math.max(Number(existingPrefs.maxItemsPerDay || 0), DEFAULT_PREFERENCES.maxItemsPerDay),
        tracks: [...(existingPrefs.tracks || []), ...missingTracks],
      });
    }
  }

  const githubClient = options.githubClient ?? createGitHubClient();
  const auth = createAuthManager({ collectorSecret, adminPin });
  const snapshotService = createSnapshotService({
    store,
    githubClient,
    curator: options.curator ?? curateRepositories,
    onPublish: options.onPublish,
  });

  let stopScheduler = () => {};
  if (enableScheduler) {
    stopScheduler = startScheduler(snapshotService);
    // Warm up today's edition on cold start if completely empty
    const today = getKSTDateString();
    store.getEdition(today).then(async (ed) => {
      if (!ed || !Array.isArray(ed.items) || ed.items.length === 0) {
        await snapshotService.publishEdition(today);
      }
    }).catch((err) => {
      console.warn(`[server] Initial warmup failed: ${err.message}`);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", "http://localhost");
      const pathname = decodeURIComponent(urlObj.pathname);
      const method = req.method || "GET";

      // 1. Health & Version
      if (method === "GET" && pathname === "/api/healthz") {
        const kstDate = getKSTDateString();
        const edition = await store.getEdition(kstDate);
        return sendJson(res, 200, {
          ok: true,
          kstDate,
          editionStatus: edition?.status || "none",
          itemCount: edition?.items?.length || 0,
        });
      }

      if (method === "GET" && (pathname === "/api/version" || pathname === "/version.json")) {
        const meta = await readVersionMeta();
        return sendJson(res, 200, meta, {
          "cache-control": "no-cache, no-store, must-revalidate",
        });
      }

      // 2. Public Editions, Archive Search & Snapshots
      if (method === "GET" && pathname === "/api/archive/search") {
        const result = await store.searchArchive({
          q: urlObj.searchParams.get("q") || "",
          track: urlObj.searchParams.get("track") || "all",
          category: urlObj.searchParams.get("category") || "all",
          date: urlObj.searchParams.get("date") || "",
          limit: urlObj.searchParams.get("limit") || "120",
        });
        const storage = await store.getStorageStats();
        return sendJson(res, 200, { ...result, storage });
      }

      if (method === "GET" && pathname === "/api/storage") {
        const storage = await store.getStorageStats();
        return sendJson(res, 200, storage);
      }

      if (method === "GET" && pathname === "/api/editions") {
        const dates = await store.listEditionDates();
        return sendJson(res, 200, {
          kstToday: getKSTDateString(),
          dates,
        });
      }

      if (method === "GET" && pathname.startsWith("/api/editions/")) {
        const reqDate = pathname.slice("/api/editions/".length);
        const dateToLoad = reqDate === "latest" ? getKSTDateString() : reqDate;
        let edition = await store.getEdition(dateToLoad);
        if (!edition && reqDate === "latest") {
          const dates = await store.listEditionDates();
          if (dates.length > 0) edition = await store.getEdition(dates[0]);
        }
        const feedback = await store.getFeedback();
        if (!edition) {
          return sendJson(res, 200, {
            date: dateToLoad,
            status: "empty",
            items: [],
            feedback,
          });
        }
        return sendJson(res, 200, { ...edition, feedback });
      }

      if (method === "GET" && pathname.startsWith("/snapshots/")) {
        const safePath = store.resolveSafeSnapshotPath(pathname);
        if (!safePath) return sendJson(res, 400, { error: "Invalid snapshot path" });
        try {
          const data = await fs.readFile(safePath);
          const ext = path.extname(safePath).toLowerCase();
          res.writeHead(200, {
            "content-type": MIME_TYPES[ext] || "application/octet-stream",
            "cache-control": "public, max-age=86400",
            ...SECURITY_HEADERS,
          });
          return res.end(data);
        } catch {
          return sendJson(res, 404, { error: "Snapshot not found" });
        }
      }

      // 3. Preferences & Feedback
      if (method === "GET" && pathname === "/api/preferences") {
        const prefs = await store.getPreferences(DEFAULT_PREFERENCES);
        return sendJson(res, 200, prefs);
      }

      if (method === "PUT" && pathname === "/api/preferences") {
        if (!auth.isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: "관리자 인증이 필요합니다." });
        }
        const body = await readJsonBody(req, 256 * 1024);
        const current = await store.getPreferences(DEFAULT_PREFERENCES);
        const merged = { ...current, ...body };
        await store.savePreferences(merged);
        await store.appendAuditLog({ action: "update_preferences", ...getClientMeta(req) });
        return sendJson(res, 200, merged);
      }

      if (method === "POST" && pathname === "/api/feedback") {
        const body = await readJsonBody(req, 64 * 1024);
        const feedback = await store.recordFeedback(body.repoFullName, body.vote, body.note);
        return sendJson(res, 200, { ok: true, feedback });
      }

      if (method === "POST" && pathname === "/api/push/subscribe") {
        const body = await readJsonBody(req, 64 * 1024);
        if (!body?.id) return sendJson(res, 400, { error: "Missing client id" });
        const count = await store.savePushClient(body);
        return sendJson(res, 200, { ok: true, subscribers: count });
      }

      // 4. Collector Endpoints (Mac ego-browser)
      if (method === "GET" && pathname === "/api/collector/targets") {
        if (!auth.isCollectorAuthorized(req)) {
          return sendJson(res, 401, { error: "Unauthorized collector" });
        }
        const dateStr = urlObj.searchParams.get("date") || getTargetEditionDateKST();
        const targets = await snapshotService.getCollectorTargets(dateStr);
        return sendJson(res, 200, { date: dateStr, targets });
      }

      if (method === "GET" && pathname === "/api/collector/pending-screenshots") {
        if (!auth.isCollectorAuthorized(req)) {
          return sendJson(res, 401, { error: "Unauthorized collector" });
        }
        const dateStr = urlObj.searchParams.get("date") || getKSTDateString();
        const targets = await snapshotService.getPendingScreenshots(dateStr);
        return sendJson(res, 200, { date: dateStr, targets });
      }

      if (method === "POST" && pathname === "/api/collector/ingest") {
        if (!auth.isCollectorAuthorized(req)) {
          return sendJson(res, 401, { error: "Unauthorized collector" });
        }
        const body = await readJsonBody(req);
        const edition = await snapshotService.ingestMacSnapshot(body);
        return sendJson(res, 200, { ok: true, date: edition.date, count: edition.items.length });
      }

      // 5. Admin Auth & Manual Trigger
      if (method === "POST" && pathname === "/api/auth/login") {
        const body = await readJsonBody(req, 16 * 1024);
        const token = auth.loginAdmin(body.pin || body.password);
        const meta = getClientMeta(req);
        if (!token) {
          await store.appendAuditLog({ action: "admin_login_failed", ...meta });
          return sendJson(res, 401, { error: "인증 코드가 올바르지 않습니다." });
        }
        await store.appendAuditLog({ action: "admin_login_success", ...meta });
        return sendJson(res, 200, { ok: true, token });
      }

      if (method === "POST" && pathname === "/api/admin/run-now") {
        if (!auth.isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: "관리자 인증이 필요합니다." });
        }
        const body = await readJsonBody(req, 16 * 1024);
        const dateStr = body.date || getKSTDateString();
        const edition = await snapshotService.publishEdition(dateStr, { force: body.force !== false });
        return sendJson(res, 200, { ok: true, date: edition.date, count: edition.items.length });
      }

      if (method === "POST" && pathname === "/api/admin/prune-snapshots") {
        if (!auth.isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: "관리자 인증이 필요합니다." });
        }
        const body = await readJsonBody(req, 16 * 1024);
        const keepDate = body.keepDate || getKSTDateString();
        const result = await store.pruneOldSnapshots([keepDate]);
        const storage = await store.getStorageStats();
        return sendJson(res, 200, { ok: true, ...result, storage });
      }

      if (method === "GET" && pathname === "/api/admin/audit") {
        if (!auth.isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: "관리자 인증이 필요합니다." });
        }
        const logs = await store.getAuditLogs(100);
        return sendJson(res, 200, { logs });
      }

      // 6. Static PWA Files
      if (method === "GET" || method === "HEAD") {
        const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(PUBLIC_DIR, relPath);
        const baseWithSep = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;
        if (!resolved.startsWith(baseWithSep)) {
          return sendJson(res, 400, { error: "Invalid path" });
        }
        try {
          const stat = await fs.stat(resolved);
          if (!stat.isFile()) return sendJson(res, 404, { error: "Not found" });
          const content = await fs.readFile(resolved);
          const ext = path.extname(resolved).toLowerCase();
          const headers = {
            "content-type": MIME_TYPES[ext] || "application/octet-stream",
            ...SECURITY_HEADERS,
          };
          if (relPath === "manifest.json" || relPath === "sw.js" || relPath === "index.html") {
            headers["cache-control"] = "no-cache, no-store, must-revalidate";
          }
          if (relPath === "sw.js") {
            headers["service-worker-allowed"] = "/";
          }
          res.writeHead(200, headers);
          return res.end(method === "HEAD" ? undefined : content);
        } catch {
          return sendJson(res, 404, { error: "Not found" });
        }
      }

      return sendJson(res, 404, { error: "Endpoint not found" });
    } catch (err) {
      const status = err?.statusCode || (/Invalid/i.test(err?.message) ? 400 : 500);
      if (status >= 500) console.error("[server] Error:", err);
      return sendJson(res, status, { error: err?.message || "Internal server error" });
    }
  });

  server.on("close", () => stopScheduler());
  return { server, store, snapshotService };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 80);
  const { server } = await createAppServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`[gitpulse-daily] listening on :${port} (KST=${getKSTDateString()})`);
  });
}
