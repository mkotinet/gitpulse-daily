import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { getKSTTimestampString } from "./kst.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALLOWED_EXTS = new Set(["webp", "png", "jpg"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIT_ENTRIES = 500;

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err?.code === "ENOENT") return fallback;
    throw err;
  }
}

async function writeJsonAtomic(filePath, data) {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmpPath, filePath);
}

/**
 * Create a filesystem-backed persistent store under dataDir.
 */
export function createStore(dataDir) {
  const rootDir = path.resolve(dataDir);
  const editionsDir = path.join(rootDir, "editions");
  const snapshotsDir = path.join(rootDir, "snapshots");
  const prefsFile = path.join(rootDir, "preferences.json");
  const feedbackFile = path.join(rootDir, "feedback.json");
  const auditFile = path.join(rootDir, "audit.json");
  const subsFile = path.join(rootDir, "push-subscriptions.json");
  const archiveIndexFile = path.join(rootDir, "archive-index.json");

  let writeChain = Promise.resolve();
  const serialized = (fn) => {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  };

  function assertValidDate(dateStr) {
    if (typeof dateStr !== "string" || !DATE_RE.test(dateStr)) {
      throw new Error(`Invalid date format: ${dateStr}`);
    }
  }

  async function upsertArchiveIndex(dateStr, edition) {
    const index = await readJsonSafe(archiveIndexFile, { byDate: {} });
    index.byDate = index.byDate || {};
    index.byDate[dateStr] = (edition.items || []).map((it) => ({
      date: dateStr,
      fullName: it.fullName,
      htmlUrl: it.htmlUrl,
      homepage: it.homepage || "",
      category: it.category || "기타",
      trackType: it.trackType || "nas-match",
      language: it.language || "Unknown",
      stars: Number(it.stars || 0),
      aiScore: Number(it.aiScore || 0),
      summaryKo: it.summaryKo || it.description || "",
      fitReasonKo: it.fitReasonKo || "",
      deployHint: it.deployHint || "",
      features: Array.isArray(it.features) ? it.features : [],
      usageSteps: Array.isArray(it.usageSteps) ? it.usageSteps : [],
      youtubeSource: it.youtubeSource || null,
      snapshotPruned: Boolean(it.snapshotPruned),
    }));
    await writeJsonAtomic(archiveIndexFile, index);
  }

  return {
    rootDir,
    snapshotsDir,

    async saveEdition(dateStr, edition) {
      assertValidDate(dateStr);
      const filePath = path.join(editionsDir, `${dateStr}.json`);
      return serialized(async () => {
        await writeJsonAtomic(filePath, edition);
        await upsertArchiveIndex(dateStr, edition);
      });
    },

    async getEdition(dateStr) {
      if (!DATE_RE.test(dateStr || "")) return null;
      const filePath = path.join(editionsDir, `${dateStr}.json`);
      return readJsonSafe(filePath, null);
    },

    async listEditionDates() {
      try {
        const entries = await fs.readdir(editionsDir);
        return entries
          .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
          .map((name) => name.slice(0, 10))
          .sort((a, b) => b.localeCompare(a));
      } catch (err) {
        if (err?.code === "ENOENT") return [];
        throw err;
      }
    },

    async saveSnapshotImage(dateStr, repoSlug, ext, buffer) {
      assertValidDate(dateStr);
      if (typeof repoSlug !== "string" || !REPO_SLUG_RE.test(repoSlug) || repoSlug.includes("..")) {
        throw new Error(`Invalid repo slug: ${repoSlug}`);
      }
      const safeExt = String(ext || "webp").toLowerCase();
      if (!ALLOWED_EXTS.has(safeExt)) {
        throw new Error(`Unsupported image extension: ${safeExt}`);
      }
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error("Empty image buffer");
      }
      if (buffer.length > MAX_IMAGE_BYTES) {
        throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} bytes`);
      }

      const safeFilename = `${repoSlug.replace("/", "__")}.${safeExt}`;
      const targetDir = path.join(snapshotsDir, dateStr);
      await ensureDir(targetDir);
      const targetFile = path.join(targetDir, safeFilename);
      const tmpPath = `${targetFile}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmpPath, buffer);
      await fs.rename(tmpPath, targetFile);
      return `/snapshots/${dateStr}/${safeFilename}`;
    },

    resolveSafeSnapshotPath(relativeUrlPath) {
      if (typeof relativeUrlPath !== "string" || !relativeUrlPath.startsWith("/snapshots/")) {
        return null;
      }
      const rel = relativeUrlPath.slice("/snapshots/".length);
      if (!rel || rel.includes("..") || rel.includes("\0")) return null;
      const resolved = path.resolve(snapshotsDir, rel);
      const baseWithSep = snapshotsDir.endsWith(path.sep) ? snapshotsDir : `${snapshotsDir}${path.sep}`;
      if (!resolved.startsWith(baseWithSep)) return null;
      return resolved;
    },

    async getPreferences(defaultPrefs) {
      return readJsonSafe(prefsFile, defaultPrefs ?? null);
    },

    async savePreferences(prefs) {
      return serialized(() => writeJsonAtomic(prefsFile, prefs));
    },

    async getFeedback() {
      return readJsonSafe(feedbackFile, {});
    },

    async recordFeedback(repoFullName, vote, note = "") {
      if (typeof repoFullName !== "string" || !REPO_SLUG_RE.test(repoFullName)) {
        throw new Error(`Invalid repo name: ${repoFullName}`);
      }
      if (!["up", "down", "bookmark", "clear"].includes(vote)) {
        throw new Error(`Invalid vote: ${vote}`);
      }
      return serialized(async () => {
        const all = await readJsonSafe(feedbackFile, {});
        const prev = all[repoFullName] || {};
        if (vote === "clear") {
          delete all[repoFullName];
        } else {
          all[repoFullName] = {
            ...prev,
            vote: vote === "bookmark" ? prev.vote || "none" : vote,
            bookmarked: vote === "bookmark" ? !prev.bookmarked : Boolean(prev.bookmarked),
            note: typeof note === "string" && note.trim() ? note.trim().slice(0, 500) : prev.note || "",
            updatedAt: getKSTTimestampString(),
          };
        }
        await writeJsonAtomic(feedbackFile, all);
        return all;
      });
    },

    async appendAuditLog(entry) {
      return serialized(async () => {
        const logs = await readJsonSafe(auditFile, []);
        logs.unshift({
          timestamp: getKSTTimestampString(),
          ...entry,
        });
        if (logs.length > MAX_AUDIT_ENTRIES) {
          logs.length = MAX_AUDIT_ENTRIES;
        }
        await writeJsonAtomic(auditFile, logs);
      });
    },

    async getAuditLogs(limit = 100) {
      const logs = await readJsonSafe(auditFile, []);
      return logs.slice(0, Math.max(1, Math.min(500, limit)));
    },

    async savePushClient(client) {
      return serialized(async () => {
        const list = await readJsonSafe(subsFile, []);
        const idx = list.findIndex((item) => item.id === client.id);
        const record = { ...client, updatedAt: getKSTTimestampString() };
        if (idx >= 0) list[idx] = record;
        else list.push(record);
        await writeJsonAtomic(subsFile, list);
        return list.length;
      });
    },

    async pruneOldSnapshots(keepDates = []) {
      const keepSet = new Set((keepDates || []).filter((d) => DATE_RE.test(d)));
      return serialized(async () => {
        const removedDates = [];
        try {
          const dirs = await fs.readdir(snapshotsDir, { withFileTypes: true });
          for (const d of dirs) {
            if (!d.isDirectory() || !DATE_RE.test(d.name)) continue;
            if (keepSet.has(d.name)) continue;
            await fs.rm(path.join(snapshotsDir, d.name), { recursive: true, force: true });
            removedDates.push(d.name);

            const edPath = path.join(editionsDir, `${d.name}.json`);
            const ed = await readJsonSafe(edPath, null);
            if (ed && Array.isArray(ed.items)) {
              ed.items = ed.items.map((item) => ({
                ...item,
                snapshotUrl: "",
                snapshotPruned: true,
              }));
              await writeJsonAtomic(edPath, ed);
              await upsertArchiveIndex(d.name, ed);
            }
          }
        } catch (err) {
          if (err?.code !== "ENOENT") throw err;
        }
        return { removedDates, keptDates: Array.from(keepSet) };
      });
    },

    async searchArchive({ q = "", track = "all", category = "all", date = "", limit = 100 } = {}) {
      let index = await readJsonSafe(archiveIndexFile, null);
      if (!index || !index.byDate) {
        // Rebuild lazily from existing editions if index hasn't been created yet
        const dates = await this.listEditionDates();
        const rebuilt = { byDate: {} };
        for (const d of dates) {
          const ed = await this.getEdition(d);
          if (ed) {
            rebuilt.byDate[d] = (ed.items || []).map((it) => ({ ...it, date: d }));
          }
        }
        index = rebuilt;
      }

      const needle = String(q || "").trim().toLowerCase();
      const dateEntries = Object.keys(index.byDate).sort((a, b) => b.localeCompare(a));
      const matched = [];

      for (const d of dateEntries) {
        if (date && d !== date) continue;
        for (const item of index.byDate[d] || []) {
          if (track !== "all" && item.trackType !== track) continue;
          if (category !== "all" && item.category !== category) continue;
          if (needle) {
            const hay = [
              item.fullName,
              item.category,
              item.language,
              item.summaryKo,
              item.fitReasonKo,
              item.deployHint,
              ...(item.features || []),
              ...(item.usageSteps || []),
              item.youtubeSource?.videoTitle || "",
            ]
              .join(" ")
              .toLowerCase();
            if (!hay.includes(needle)) continue;
          }
          matched.push(item);
        }
      }

      const max = Math.max(1, Math.min(300, Number(limit) || 100));
      return {
        total: matched.length,
        dates: dateEntries,
        items: matched.slice(0, max),
      };
    },

    async getStorageStats() {
      let snapshotDirs = 0;
      let snapshotFiles = 0;
      let snapshotBytes = 0;
      try {
        const dirs = await fs.readdir(snapshotsDir, { withFileTypes: true });
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          snapshotDirs++;
          const files = await fs.readdir(path.join(snapshotsDir, d.name));
          for (const f of files) {
            const st = await fs.stat(path.join(snapshotsDir, d.name, f)).catch(() => null);
            if (st?.isFile()) {
              snapshotFiles++;
              snapshotBytes += st.size;
            }
          }
        }
      } catch {}
      const dates = await this.listEditionDates();
      return {
        editionDays: dates.length,
        snapshotDirs,
        snapshotFiles,
        snapshotMB: Number((snapshotBytes / (1024 * 1024)).toFixed(2)),
      };
    },
  };
}
