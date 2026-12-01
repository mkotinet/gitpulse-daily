export const DEFAULT_PREFERENCES = {
  nasWeight: 0.7,
  geminiWeight: 0.3,
  minStars: 300,
  perCategoryCount: 5,
  maxItemsPerDay: 50,
  briefingHourKST: 0,
  briefingMinuteKST: 0,
  preferredLanguages: ["TypeScript", "JavaScript", "Python", "Go", "Rust", "Shell"],
  tracks: [
    {
      id: "nas-engineering",
      name: "엔지니어링·도면·문서",
      trackType: "nas-match",
      weight: 1.0,
      enabled: true,
      nasAnchorApps: ["spec-smart-viewer", "drawing-smart-viewer", "field-eng-toolkit", "pid-analyzer"],
      keywords: ["cad", "dxf", "pdf", "ocr", "excel", "sheet", "engineering", "diagram", "viewer", "document", "markdown"],
      searchTerms: ["self-hosted pdf ocr docker", "cad viewer web", "excel parser automation"],
    },
    {
      id: "nas-automation",
      name: "자동화·워크플로우·모니터링",
      trackType: "nas-match",
      weight: 1.0,
      enabled: true,
      nasAnchorApps: ["n8n-920", "grafana-920", "dozzle-920", "glances-920", "influxdb-920"],
      keywords: ["n8n", "workflow", "automation", "grafana", "monitoring", "metrics", "logs", "docker", "cron", "webhook"],
      searchTerms: ["workflow automation self-hosted", "docker monitoring dashboard", "cron scheduler web ui"],
    },
    {
      id: "nas-security",
      name: "네트워크·보안·프록시·백업",
      trackType: "nas-match",
      weight: 0.95,
      enabled: true,
      nasAnchorApps: ["npm-1019", "authelia-1019", "mitmproxy-920", "nsm-recovery-hub"],
      keywords: ["proxy", "nginx", "ssl", "auth", "sso", "2fa", "security", "backup", "recovery", "wireguard", "vpn", "tunnel"],
      searchTerms: ["reverse proxy docker", "self-hosted sso 2fa", "encrypted backup nas"],
    },
    {
      id: "nas-media",
      name: "파일·미디어·다운로더",
      trackType: "nas-match",
      weight: 0.9,
      enabled: true,
      nasAnchorApps: ["plex-1019", "metube-1019", "aria2-pro-1019", "filebrowser-1019", "gphoto-family-sync"],
      keywords: ["media", "plex", "yt-dlp", "youtube", "downloader", "aria2", "filebrowser", "photo", "exif", "webp", "gallery"],
      searchTerms: ["self-hosted photo gallery", "yt-dlp web ui docker", "web file manager self-hosted"],
    },
    {
      id: "nas-ai-rag",
      name: "AI·RAG·학습·퀴즈",
      trackType: "nas-match",
      weight: 0.95,
      enabled: true,
      nasAnchorApps: ["law-finder", "zocbo-api", "haru", "haruelec"],
      keywords: ["gemini", "rag", "llm", "search", "quiz", "learning", "pwa", "fastapi", "knowledge", "vector"],
      searchTerms: ["local rag knowledge base", "gemini ai web app", "pwa learning app"],
    },
    {
      id: "nas-homelab",
      name: "홈랩·NAS 관리·포털",
      trackType: "nas-match",
      weight: 1.0,
      enabled: true,
      nasAnchorApps: ["danmin-apps", "portainer-1019", "portainer-920", "dsm-1019"],
      keywords: ["homelab", "self-hosted", "selfhosted", "synology", "nas", "portainer", "compose", "dashboard", "launcher"],
      searchTerms: ["homelab dashboard docker", "awesome self-hosted docker", "synology nas docker"],
    },
    {
      id: "gemini-agents-mcp",
      name: "AI 에이전트 & MCP 툴링",
      trackType: "gemini-expand",
      weight: 0.8,
      enabled: true,
      nasAnchorApps: ["Gemini 추천 확장"],
      keywords: ["mcp", "agent", "browser", "playwright", "cli", "ollama", "tool", "automation", "copilot"],
      searchTerms: ["mcp server", "ai coding agent cli", "browser automation agent"],
    },
    {
      id: "gemini-selfhosted-next",
      name: "차세대 셀프호스팅 유틸리티",
      trackType: "gemini-expand",
      weight: 0.8,
      enabled: true,
      nasAnchorApps: ["Gemini 추천 확장"],
      keywords: ["docker-compose", "sqlite", "lightweight", "home-server", "privacy", "bookmark", "rss", "notes"],
      searchTerms: ["lightweight selfhosted sqlite docker", "privacy home server app"],
    },
    {
      id: "gemini-ui-viz",
      name: "시각화 · UI · PWA 생산성",
      trackType: "gemini-expand",
      weight: 0.75,
      enabled: true,
      nasAnchorApps: ["Gemini 추천 확장"],
      keywords: ["pwa", "visualization", "chart", "canvas", "mermaid", "ui", "tailwind", "vanilla"],
      searchTerms: ["pwa offline web app", "interactive diagram visualization"],
    },
    {
      id: "youtube-github-picks",
      name: "유튜브 추천 깃허브",
      trackType: "youtube-pick",
      weight: 0.95,
      enabled: true,
      nasAnchorApps: ["YouTube 테크 채널 추천"],
      keywords: ["youtube", "tutorial", "homelab", "self-hosted", "open-source", "showcase"],
      searchTerms: ["youtube homelab self-hosted docker", "featured on youtube open source"],
    },
  ],
};

/**
 * Score a GitHub repository heuristically against NAS tracks, Gemini expansion tracks, and user feedback.
 */
export function scoreRepoHeuristic(repo, prefs = DEFAULT_PREFERENCES, feedback = {}) {
  const fullName = repo.fullName || repo.full_name || "";
  const fb = feedback[fullName];
  if (fb?.vote === "down") {
    return {
      score: -1,
      excluded: true,
      category: "제외됨",
      trackType: "excluded",
      matchedKeywords: [],
    };
  }

  const text = [
    fullName,
    repo.description || "",
    Array.isArray(repo.topics) ? repo.topics.join(" ") : "",
    repo.language || "",
  ]
    .join(" ")
    .toLowerCase();

  let bestTrack = null;
  let bestTrackScore = 0;
  let bestKeywords = [];

  for (const track of prefs.tracks || DEFAULT_PREFERENCES.tracks) {
    if (!track.enabled) continue;
    const hits = [];
    for (const kw of track.keywords || []) {
      if (text.includes(kw.toLowerCase())) hits.push(kw);
    }
    if (hits.length === 0) continue;

    const baseRatio = track.trackType === "nas-match" ? prefs.nasWeight ?? 0.7 : prefs.geminiWeight ?? 0.3;
    const raw = (hits.length * 14 + (track.weight || 1) * 20) * (0.65 + baseRatio * 0.6);
    if (raw > bestTrackScore) {
      bestTrackScore = raw;
      bestTrack = track;
      bestKeywords = hits;
    }
  }

  const stars = Number(repo.stars ?? repo.stargazers_count ?? 0);
  const starBonus = Math.min(28, Math.log10(Math.max(10, stars)) * 6.5);
  const langBonus = (prefs.preferredLanguages || []).some(
    (l) => l.toLowerCase() === String(repo.language || "").toLowerCase()
  )
    ? 6
    : 0;
  const feedbackBonus = fb?.vote === "up" ? 15 : fb?.bookmarked ? 8 : 0;

  const totalScore = Math.round(Math.min(100, bestTrackScore + starBonus + langBonus + feedbackBonus));

  if (repo.youtubeSource) {
    return {
      score: Math.max(totalScore, Math.round(Math.min(100, 76 + starBonus + feedbackBonus))),
      excluded: false,
      category: "유튜브 추천 깃허브",
      trackId: "youtube-github-picks",
      trackType: "youtube-pick",
      matchedKeywords: bestKeywords.length > 0 ? bestKeywords : ["youtube"],
    };
  }

  return {
    score: totalScore,
    excluded: false,
    category: bestTrack ? bestTrack.name : "기타 오픈소스",
    trackId: bestTrack ? bestTrack.id : "general",
    trackType: bestTrack ? bestTrack.trackType : "gemini-expand",
    matchedKeywords: bestKeywords,
  };
}

/**
 * Build deterministic GitHub Search API queries covering NAS-match and Gemini-expand tracks.
 */
export function buildGitHubSearchQueries(prefs = DEFAULT_PREFERENCES, sinceDate = "2026-11-01") {
  const minStars = Number(prefs.minStars ?? 300);
  const queries = [
    {
      trackType: "nas-match",
      category: "홈랩·NAS 관리·포털",
      query: `self-hosted OR docker-compose pushed:>=${sinceDate} stars:>=${minStars}`,
    },
  ];

  for (const track of prefs.tracks || DEFAULT_PREFERENCES.tracks) {
    if (!track.enabled || !Array.isArray(track.searchTerms) || track.searchTerms.length === 0) continue;
    const term = track.searchTerms[0];
    queries.push({
      trackType: track.trackType,
      category: track.name,
      query: `${term} pushed:>=${sinceDate} stars:>=${Math.max(100, Math.floor(minStars * 0.6))}`,
    });
  }
  return queries;
}
