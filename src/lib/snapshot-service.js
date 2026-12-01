import { getKSTTimestampString } from "./kst.js";
import { DEFAULT_PREFERENCES } from "./profile.js";

/**
 * Orchestrate Mac ego-browser ingestion, NAS API fallback, lazy backfill, and 00:00 KST publishing.
 */
export function createSnapshotService({ store, githubClient, curator, onPublish }) {
  async function generateCuratedPool() {
    const prefs = (await store.getPreferences(DEFAULT_PREFERENCES)) || DEFAULT_PREFERENCES;
    const feedback = await store.getFeedback();
    const candidates = await githubClient.fetchTrendingCandidates(prefs);
    return curator(candidates, prefs, feedback);
  }

  return {
    async getCollectorTargets(dateStr) {
      const existing = await store.getEdition(dateStr);
      if (existing && Array.isArray(existing.items) && existing.items.length > 0) {
        return existing.items.map((item) => ({
          ...item,
          targetUrl: item.htmlUrl,
        }));
      }

      const curated = await generateCuratedPool();
      const draft = {
        date: dateStr,
        status: "draft",
        mode: "pending-mac",
        createdAt: getKSTTimestampString(),
        updatedAt: getKSTTimestampString(),
        items: curated.map((c) => ({
          ...c,
          snapshotUrl: "",
          snapshotSource: "pending",
        })),
      };
      if (draft.items.length > 0) {
        await store.saveEdition(dateStr, draft);
      }
      return draft.items.map((item) => ({
        ...item,
        targetUrl: item.htmlUrl,
      }));
    },

    async ingestMacSnapshot(payload) {
      const dateStr = payload?.date;
      if (!dateStr || !Array.isArray(payload?.items)) {
        throw new Error("Invalid ingest payload: date and items[] required");
      }

      const existing = (await store.getEdition(dateStr)) || {
        date: dateStr,
        status: "draft",
        mode: "hybrid-ego-browser",
        createdAt: getKSTTimestampString(),
        items: [],
      };

      const itemMap = new Map((existing.items || []).map((it) => [it.fullName, it]));

      for (const incoming of payload.items) {
        if (!incoming?.fullName) continue;
        const prev = itemMap.get(incoming.fullName) || {};
        let snapshotUrl = prev.snapshotUrl || "";
        let snapshotSource = prev.snapshotSource || "nas-api-fallback";

        if (incoming.screenshotBase64) {
          const buf = Buffer.from(incoming.screenshotBase64, "base64");
          const ext = incoming.screenshotExt || "webp";
          snapshotUrl = await store.saveSnapshotImage(dateStr, incoming.fullName, ext, buf);
          snapshotSource = "ego-browser";
        }

        if (payload.backfillOnly && !itemMap.has(incoming.fullName)) {
          continue;
        }

        const merged = {
          ...prev,
          ...incoming,
          snapshotUrl,
          snapshotSource,
          capturedAt: getKSTTimestampString(),
        };
        delete merged.screenshotBase64;
        delete merged.screenshotExt;
        itemMap.set(incoming.fullName, merged);
      }

      const updated = {
        ...existing,
        mode: "hybrid-ego-browser",
        updatedAt: getKSTTimestampString(),
        items: Array.from(itemMap.values()),
      };
      await store.saveEdition(dateStr, updated);
      if (!payload.backfillOnly) {
        await store.pruneOldSnapshots([dateStr]);
      }
      await store.appendAuditLog({
        action: payload.backfillOnly ? "mac_backfill_ingest" : "mac_ego_ingest",
        date: dateStr,
        count: payload.items.length,
      });
      return updated;
    },

    async runFallbackIfMissing(dateStr) {
      const existing = await store.getEdition(dateStr);
      const hasMacCapture =
        existing &&
        Array.isArray(existing.items) &&
        existing.items.some((item) => item.snapshotSource === "ego-browser");

      if (hasMacCapture) {
        return { action: "skipped", edition: existing };
      }

      const baseItems =
        existing && Array.isArray(existing.items) && existing.items.length > 0
          ? existing.items
          : await generateCuratedPool();

      const enrichedItems = [];
      for (const item of baseItems) {
        let snapshotUrl = item.snapshotUrl || "";
        let snapshotSource = item.snapshotSource || "nas-api-fallback";
        if (!snapshotUrl) {
          const imgBuf = await githubClient.fetchOgPreview(item.fullName);
          if (imgBuf) {
            try {
              snapshotUrl = await store.saveSnapshotImage(dateStr, item.fullName, "png", imgBuf);
            } catch (err) {
              console.warn(`[snapshot-service] OG image save skipped for ${item.fullName}: ${err.message}`);
            }
          }
          snapshotSource = "nas-api-fallback";
        }
        enrichedItems.push({
          ...item,
          snapshotUrl,
          snapshotSource,
          capturedAt: item.capturedAt || getKSTTimestampString(),
        });
      }

      const edition = {
        date: dateStr,
        status: existing?.status === "published" ? "published" : "ready",
        mode: "nas-api-fallback",
        createdAt: existing?.createdAt || getKSTTimestampString(),
        updatedAt: getKSTTimestampString(),
        items: enrichedItems,
      };
      await store.saveEdition(dateStr, edition);
      await store.appendAuditLog({
        action: "nas_api_fallback",
        date: dateStr,
        count: enrichedItems.length,
      });
      return { action: "generated", edition };
    },

    async publishEdition(dateStr, options = {}) {
      let edition = options.force ? null : await store.getEdition(dateStr);
      if (!edition || !Array.isArray(edition.items) || edition.items.length === 0) {
        if (options.force) {
          const curated = await generateCuratedPool();
          const freshItems = [];
          for (const item of curated) {
            let snapshotUrl = "";
            const imgBuf = await githubClient.fetchOgPreview(item.fullName);
            if (imgBuf) {
              try {
                snapshotUrl = await store.saveSnapshotImage(dateStr, item.fullName, "png", imgBuf);
              } catch {}
            }
            freshItems.push({
              ...item,
              snapshotUrl,
              snapshotSource: "nas-api-fallback",
              capturedAt: getKSTTimestampString(),
            });
          }
          edition = {
            date: dateStr,
            status: "ready",
            mode: "nas-api-fallback",
            createdAt: getKSTTimestampString(),
            updatedAt: getKSTTimestampString(),
            items: freshItems,
          };
          await store.saveEdition(dateStr, edition);
        } else {
          const fb = await this.runFallbackIfMissing(dateStr);
          edition = fb.edition;
        }
      }

      const published = {
        ...edition,
        status: "published",
        publishedAt: edition.publishedAt || getKSTTimestampString(),
        updatedAt: getKSTTimestampString(),
      };
      await store.saveEdition(dateStr, published);
      await store.pruneOldSnapshots([dateStr]);
      await store.appendAuditLog({
        action: "publish_edition",
        date: dateStr,
        count: published.items.length,
      });
      if (typeof onPublish === "function") {
        await onPublish(published).catch((err) => {
          console.warn(`[snapshot-service] onPublish hook error: ${err.message}`);
        });
      }
      return published;
    },

    async getPendingScreenshots(dateStr) {
      const edition = await store.getEdition(dateStr);
      if (!edition || !Array.isArray(edition.items)) return [];
      return edition.items
        .filter((item) => item.snapshotSource !== "ego-browser")
        .map((item) => ({
          fullName: item.fullName,
          htmlUrl: item.htmlUrl,
          homepage: item.homepage || "",
          targetUrl: item.htmlUrl,
        }));
    },
  };
}
