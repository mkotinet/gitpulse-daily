export const DEFAULT_YOUTUBE_CHANNELS = [
  { name: "Awesome Open Source", channelId: "UCwFpzG5MK5Shg_ncAhrgr9g" },
  { name: "Techno Tim", channelId: "UCOk-gHyjcWZNj3Br4oxwh0A" },
  { name: "NetworkChuck", channelId: "UC9x0AN7BWHpCDHSm9NiJFJQ" },
  { name: "Christian Lempa", channelId: "UCZNhwA1B5YqiY1nLzmM0ZRg" },
  { name: "Fireship", channelId: "UCsBjURrPoezykLs9EqgamOA" },
  { name: "조코딩 JoCoding", channelId: "UCQNE2JmbasNYbjGAcuBiRRg" },
];

const RESERVED_GITHUB_OWNERS = new Set([
  "sponsors",
  "topics",
  "orgs",
  "settings",
  "features",
  "marketplace",
  "explore",
  "trending",
  "login",
  "signup",
  "about",
  "pricing",
  "blog",
  "site",
]);

function decodeXmlEntities(text) {
  return String(text || "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'");
}

function extractTag(block, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, "i");
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1].trim()) : "";
}

/**
 * Parse a YouTube Atom RSS feed and extract GitHub repository slugs mentioned in video descriptions.
 */
export function parseYouTubeAtomFeed(xml, fallbackChannelName = "YouTube") {
  if (!xml || typeof xml !== "string") return [];
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const results = [];
  const seen = new Set();

  for (const entry of entries) {
    const videoTitle = extractTag(entry, "title");
    const linkMatch = entry.match(/<link[^>]+href="([^"]+)"/i);
    const videoUrl = linkMatch ? decodeXmlEntities(linkMatch[1]) : "";
    const authorMatch = entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i);
    const channelName = authorMatch ? decodeXmlEntities(authorMatch[1].trim()) : fallbackChannelName;
    const publishedAt = extractTag(entry, "published");
    const desc = extractTag(entry, "media:description");

    const ghMatches = desc.match(/https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi) || [];
    for (const rawUrl of ghMatches) {
      const m = rawUrl.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
      if (!m) continue;
      const owner = m[1];
      let repo = m[2].replace(/\.git$/i, "").replace(/[.,;:!?)'"]+$/, "");
      if (!owner || !repo || RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) continue;

      const fullName = `${owner}/${repo}`;
      if (seen.has(fullName)) continue;
      seen.add(fullName);

      results.push({
        fullName,
        htmlUrl: `https://github.com/${fullName}`,
        youtubeSource: {
          channelName,
          videoTitle,
          videoUrl,
          publishedAt,
        },
      });
    }
  }

  return results;
}

/**
 * Fetch recent GitHub repository mentions across curated tech/homelab YouTube channels.
 */
export async function fetchYouTubeGitHubPicks(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const channels = options.channels ?? DEFAULT_YOUTUBE_CHANNELS;
  const seen = new Map();

  await Promise.allSettled(
    channels.map(async (ch) => {
      const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channelId)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetchImpl(feedUrl, {
          signal: controller.signal,
          headers: { "user-agent": "GitPulse-Daily/1.1" },
        });
        if (!resp.ok) return;
        const xml = await resp.text();
        for (const hit of parseYouTubeAtomFeed(xml, ch.name)) {
          if (!seen.has(hit.fullName)) seen.set(hit.fullName, hit);
        }
      } catch {
        // Ignore individual feed timeout/errors
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return Array.from(seen.values());
}
