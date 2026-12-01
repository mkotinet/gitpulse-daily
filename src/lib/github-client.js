import { addDaysKST, getKSTDateString } from "./kst.js";
import { buildGitHubSearchQueries, DEFAULT_PREFERENCES } from "./profile.js";

/**
 * Create a lightweight GitHub REST API & OpenGraph image client.
 */
export function createGitHubClient(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken ?? process.env.GITHUB_TOKEN ?? "";

  function headers(accept = "application/vnd.github+json") {
    const h = {
      accept,
      "user-agent": "GitPulse-Daily/1.0 (+https://gitpulse.danminlove.com)",
    };
    if (token) h.authorization = `Bearer ${token}`;
    return h;
  }

  return {
    async fetchTrendingCandidates(prefs = DEFAULT_PREFERENCES, now = new Date()) {
      const todayKst = getKSTDateString(now);
      const sinceDate = addDaysKST(todayKst, -14);
      const queries = buildGitHubSearchQueries(prefs, sinceDate);

      const seen = new Map();
      // Keep query count bounded to stay well under unauthenticated rate limits (10 req/min Search API)
      const selectedQueries = token ? queries : queries.slice(0, 5);

      for (const q of selectedQueries) {
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q.query)}&sort=stars&order=desc&per_page=10`;
        try {
          const resp = await fetchImpl(url, { headers: headers() });
          if (resp.status === 403 || resp.status === 429) {
            console.warn(`[github-client] Rate limited (${resp.status}) on query "${q.category}", using collected pool.`);
            break;
          }
          if (!resp.ok) {
            console.warn(`[github-client] Search HTTP ${resp.status} for ${q.category}`);
            continue;
          }
          const json = await resp.json();
          for (const item of json.items || []) {
            if (!item?.full_name || seen.has(item.full_name)) continue;
            seen.set(item.full_name, {
              fullName: item.full_name,
              htmlUrl: item.html_url,
              homepage: item.homepage || "",
              description: item.description || "",
              language: item.language || "Unknown",
              stars: Number(item.stargazers_count || 0),
              forks: Number(item.forks_count || 0),
              topics: Array.isArray(item.topics) ? item.topics : [],
              updatedAt: item.pushed_at || item.updated_at || "",
            });
          }
        } catch (err) {
          console.warn(`[github-client] Fetch error for ${q.category}: ${err.message}`);
        }
      }

      return Array.from(seen.values());
    },

    async fetchOgPreview(fullName) {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName || "")) {
        return null;
      }
      const ogUrl = `https://opengraph.githubassets.com/1/${fullName}`;
      try {
        const resp = await fetchImpl(ogUrl, {
          headers: { "user-agent": "GitPulse-Daily/1.0" },
        });
        if (!resp.ok) return null;
        const ab = await resp.arrayBuffer();
        const buf = Buffer.from(ab);
        return buf.length > 0 ? buf : null;
      } catch {
        return null;
      }
    },
  };
}
