import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Build an ego-browser nodejs ESM script that reuses TaskSpace "gitpulse-daily" and Page "p1".
 */
export function buildEgoScript(targets) {
  const serializedTargets = JSON.stringify(targets);
  return `
const targets = ${serializedTargets};
const task = await taskSpace("gitpulse-daily");
const page = task.page("p1");
const results = [];

try {
  for (const item of targets) {
    let ok = false;
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await page.goto(item.targetUrl, { timeout: 20000 });
        await page.waitForLoadState("load", { timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(450);
        await page.screenshot({ path: item.outPath });
        ok = true;
        break;
      } catch (err) {
        lastError = err?.message || String(err);
      }
    }
    results.push({ fullName: item.fullName, outPath: item.outPath, ok, error: ok ? "" : lastError });
  }
} finally {
  await task.finish({ keep: [] });
}

console.log(JSON.stringify({ results }));
`.trim();
}

function runCommand(cmd, args, stdinText = "", timeoutMs = 180_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(0, 300)}`));
    });

    if (stdinText) child.stdin.write(stdinText);
    child.stdin.end();
  });
}

async function optimizeImage(pngPath, jpgPath) {
  try {
    await runCommand("sips", ["-Z", "1200", "-s", "format", "jpeg", "-s", "formatOptions", "82", pngPath, "--out", jpgPath], "", 20_000);
    const buf = await fs.readFile(jpgPath);
    return { buffer: buf, ext: "jpg" };
  } catch {
    const buf = await fs.readFile(pngPath);
    return { buffer: buf, ext: "png" };
  }
}

export async function runCollector({
  serverUrl = process.env.GITPULSE_URL || "https://gitpulse.danminlove.com",
  collectorSecret = process.env.COLLECTOR_SECRET || "",
  backfill = false,
  date = "",
} = {}) {
  if (!collectorSecret) {
    throw new Error("COLLECTOR_SECRET environment variable is required");
  }

  const endpoint = backfill ? "/api/collector/pending-screenshots" : "/api/collector/targets";
  const query = date ? `?date=${encodeURIComponent(date)}` : "";
  const resp = await fetch(`${serverUrl.replace(/\/$/, "")}${endpoint}${query}`, {
    headers: { authorization: `Bearer ${collectorSecret}` },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch targets: HTTP ${resp.status}`);
  }
  const { date: targetDate, targets } = await resp.json();
  if (!Array.isArray(targets) || targets.length === 0) {
    console.log(`[mac-collector] No targets for ${targetDate} (backfill=${backfill})`);
    return { date: targetDate, uploaded: 0 };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitpulse-ego-"));
  const jobs = targets.map((t) => {
    const slug = t.fullName.replace("/", "__");
    return {
      ...t,
      targetUrl: t.homepage && /^https?:\/\//i.test(t.homepage) ? t.homepage : t.htmlUrl,
      outPath: path.join(tmpDir, `${slug}.png`),
      jpgPath: path.join(tmpDir, `${slug}.jpg`),
    };
  });

  try {
    const script = buildEgoScript(jobs);
    await runCommand("ego-browser", ["nodejs"], script, 360_000);

    const uploadItems = [];
    for (const job of jobs) {
      try {
        await fs.access(job.outPath);
      } catch {
        continue;
      }
      const { buffer, ext } = await optimizeImage(job.outPath, job.jpgPath);
      uploadItems.push({
        fullName: job.fullName,
        htmlUrl: job.htmlUrl,
        homepage: job.homepage,
        stars: job.stars,
        language: job.language,
        category: job.category,
        trackType: job.trackType,
        aiScore: job.aiScore,
        summaryKo: job.summaryKo,
        fitReasonKo: job.fitReasonKo,
        deployHint: job.deployHint,
        features: job.features,
        usageSteps: job.usageSteps,
        youtubeSource: job.youtubeSource,
        curatorMode: job.curatorMode,
        screenshotBase64: buffer.toString("base64"),
        screenshotExt: ext,
      });
    }

    if (uploadItems.length === 0) {
      console.log("[mac-collector] No screenshots captured.");
      return { date: targetDate, uploaded: 0 };
    }

    const ingestResp = await fetch(`${serverUrl.replace(/\/$/, "")}/api/collector/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${collectorSecret}`,
      },
      body: JSON.stringify({
        date: targetDate,
        backfillOnly: backfill,
        items: uploadItems,
      }),
    });
    if (!ingestResp.ok) {
      throw new Error(`Ingest failed: HTTP ${ingestResp.status}`);
    }
    const result = await ingestResp.json();
    console.log(`[mac-collector] Uploaded ${result.count} snapshots for ${result.date}`);
    return { date: result.date, uploaded: result.count };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const backfill = args.has("--backfill");
  const dateArg = process.argv.find((a) => a.startsWith("--date="))?.split("=")[1] || "";
  runCollector({ backfill, date: dateArg }).catch((err) => {
    console.error("[mac-collector] Fatal:", err);
    process.exit(1);
  });
}
