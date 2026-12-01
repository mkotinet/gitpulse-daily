import test from "node:test";
import assert from "node:assert/strict";
import { parseYouTubeAtomFeed } from "../src/lib/youtube-client.js";
import { extractReadmeSummary, curateRepositories } from "../src/lib/gemini-curator.js";
import { DEFAULT_PREFERENCES } from "../src/lib/profile.js";

test("extracts GitHub owner/repo slugs and video metadata from YouTube Atom XML", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
    <title>Awesome Open Source</title>
    <entry>
      <title>Self-Hosted Homelab Dashboard &amp; Monitor</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/>
      <author><name>Awesome Open Source</name></author>
      <published>2026-11-30T10:00:00+00:00</published>
      <media:group>
        <media:description>Check out https://github.com/gethomepage/homepage and https://github.com/louislam/uptime-kuma/issues today!</media:description>
      </media:group>
    </entry>
  </feed>`;

  const hits = parseYouTubeAtomFeed(xml, "Awesome Open Source");
  assert.equal(hits.length, 2);
  assert.equal(hits[0].fullName, "gethomepage/homepage");
  assert.equal(hits[0].youtubeSource.videoTitle, "Self-Hosted Homelab Dashboard & Monitor");
  assert.equal(hits[0].youtubeSource.videoUrl, "https://www.youtube.com/watch?v=abc123");
  assert.equal(hits[1].fullName, "louislam/uptime-kuma");
});

test("extracts features and installation/usage steps from README markdown", () => {
  const readme = `
# DemoApp
A fast self-hosted document hub.

## Features
- Automatic OCR indexing for PDF and CAD files
- Real-time Docker health monitoring
- Mobile PWA offline cache

## Installation
\`\`\`bash
docker compose up -d
\`\`\`
Visit http://localhost:8080 to configure your admin account.
`;

  const parsed = extractReadmeSummary(readme);
  assert.ok(parsed.features.length >= 3);
  assert.match(parsed.features[0], /OCR/i);
  assert.ok(parsed.usageSteps.length >= 2);
  assert.ok(parsed.usageSteps.some((s) => s.includes("docker compose up -d")));
});

test("selects up to 5 items per category across NAS, Gemini, and YouTube tracks", async () => {
  const candidates = [];
  for (let i = 1; i <= 7; i++) {
    candidates.push({
      fullName: `nas/eng-${i}`,
      htmlUrl: `https://github.com/nas/eng-${i}`,
      description: `Self-hosted CAD PDF OCR viewer #${i}`,
      topics: ["cad", "pdf", "ocr", "docker"],
      stars: 1000 + i,
      language: "TypeScript",
    });
    candidates.push({
      fullName: `yt/pick-${i}`,
      htmlUrl: `https://github.com/yt/pick-${i}`,
      description: `YouTube featured open source tool #${i}`,
      topics: ["self-hosted"],
      stars: 2000 + i,
      language: "Go",
      youtubeSource: {
        channelName: "Techno Tim",
        videoTitle: `Top Homelab App #${i}`,
        videoUrl: `https://www.youtube.com/watch?v=vid${i}`,
      },
    });
  }

  const curated = await curateRepositories(candidates, { ...DEFAULT_PREFERENCES, perCategoryCount: 5 }, {});
  const engItems = curated.filter((c) => c.category === "엔지니어링·도면·문서");
  const ytItems = curated.filter((c) => c.trackType === "youtube-pick");
  assert.equal(engItems.length, 5);
  assert.equal(ytItems.length, 5);
  assert.ok(Array.isArray(curated[0].features) && curated[0].features.length > 0);
  assert.ok(Array.isArray(curated[0].usageSteps) && curated[0].usageSteps.length > 0);
});
