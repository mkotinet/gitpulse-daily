import { addDaysKST, getKSTDateString } from "./kst.js";
import { buildGitHubSearchQueries, DEFAULT_PREFERENCES } from "./profile.js";
import { fetchYouTubeGitHubPicks } from "./youtube-client.js";

/**
 * Create a lightweight GitHub REST API, raw README, YouTube pick, and OpenGraph image client.
 */
export function createGitHubClient(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken ?? process.env.GITHUB_TOKEN ?? "";

  function headers(accept = "application/vnd.github+json") {
    const h = {
      accept,
      "user-agent": "GitPulse-Daily/1.1 (+https://gitpulse.danminlove.com)",
    };
    if (token) h.authorization = `Bearer ${token}`;
    return h;
  }

  async function fetchRawReadme(fullName) {
    for (const branch of ["HEAD", "main", "master"]) {
      const rawUrl = `https://raw.githubusercontent.com/${fullName}/${branch}/README.md`;
      try {
        const resp = await fetchImpl(rawUrl, {
          headers: { "user-agent": "GitPulse-Daily/1.1" },
        });
        if (resp.ok) {
          const text = await resp.text();
          if (text && text.length > 20) return text.slice(0, 6000);
        }
      } catch {
        // try next branch
      }
    }
    return "";
  }

  async function fetchRepoMetadata(fullName) {
    const url = `https://api.github.com/repos/${fullName}`;
    try {
      const resp = await fetchImpl(url, { headers: headers() });
      if (!resp.ok) return null;
      const item = await resp.json();
      if (!item?.full_name) return null;
      return {
        fullName: item.full_name,
        htmlUrl: item.html_url,
        homepage: item.homepage || "",
        description: item.description || "",
        language: item.language || "Unknown",
        stars: Number(item.stargazers_count || 0),
        forks: Number(item.forks_count || 0),
        topics: Array.isArray(item.topics) ? item.topics : [],
        updatedAt: item.pushed_at || item.updated_at || "",
      };
    } catch {
      return null;
    }
  }

  return {
    fetchRawReadme,
    fetchRepoMetadata,

    async fetchTrendingCandidates(prefs = DEFAULT_PREFERENCES, now = new Date()) {
      const todayKst = getKSTDateString(now);
      const sinceDate = addDaysKST(todayKst, -21);
      const queries = buildGitHubSearchQueries(prefs, sinceDate);

      const seen = new Map();
      // Keep Search API calls within unauthenticated burst limit (10/min)
      const selectedQueries = token ? queries : queries.slice(0, 9);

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
              suggestedCategory: q.category,
              suggestedTrackType: q.trackType,
            });
          }
        } catch (err) {
          console.warn(`[github-client] Fetch error for ${q.category}: ${err.message}`);
        }
      }

      // Enrich with YouTube RSS tech channel GitHub picks
      try {
        const ytPicks = await fetchYouTubeGitHubPicks({ fetchImpl });
        for (const pick of ytPicks.slice(0, 8)) {
          if (seen.has(pick.fullName)) {
            const existing = seen.get(pick.fullName);
            existing.youtubeSource = pick.youtubeSource;
            continue;
          }
          const meta = await fetchRepoMetadata(pick.fullName);
          seen.set(pick.fullName, {
            fullName: pick.fullName,
            htmlUrl: meta?.htmlUrl || pick.htmlUrl,
            homepage: meta?.homepage || "",
            description: meta?.description || `YouTube '${pick.youtubeSource.videoTitle}' 추천 오픈소스`,
            language: meta?.language || "Unknown",
            stars: meta?.stars || 0,
            forks: meta?.forks || 0,
            topics: meta?.topics || ["youtube", "open-source"],
            updatedAt: meta?.updatedAt || "",
            youtubeSource: pick.youtubeSource,
          });
        }
      } catch (err) {
        console.warn(`[github-client] YouTube picks error: ${err.message}`);
      }

      // Fetch raw README snippets in parallel batches (no GitHub API quota cost)
      const list = Array.from(seen.values());
      await Promise.allSettled(
        list.slice(0, 55).map(async (repo) => {
          const readme = await fetchRawReadme(repo.fullName);
          if (readme) repo.readmeSnippet = readme;
        })
      );

      return list;
    },

    async fetchOgPreview(fullName) {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName || "")) {
        return null;
      }
      const ogUrl = `https://opengraph.githubassets.com/1/${fullName}`;
      try {
        const resp = await fetchImpl(ogUrl, {
          headers: { "user-agent": "GitPulse-Daily/1.1" },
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
