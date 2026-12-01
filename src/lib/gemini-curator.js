import { DEFAULT_PREFERENCES, scoreRepoHeuristic } from "./profile.js";

function extractJsonObject(text) {
  if (!text) return null;
  const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function stripMarkdownNoise(line) {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/[*_~]/g, "")
    .trim();
}

/**
 * Extract structured features and installation/usage steps from README markdown.
 */
export function extractReadmeSummary(readmeText = "") {
  const features = [];
  const usageSteps = [];

  if (typeof readmeText === "string" && readmeText.trim()) {
    const lines = readmeText.split(/\r?\n/);
    let section = "intro";
    let inCodeBlock = false;
    let codeBuffer = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.startsWith("```")) {
        if (!inCodeBlock) {
          inCodeBlock = true;
          codeBuffer = [];
        } else {
          inCodeBlock = false;
          const cmd = codeBuffer.join(" ").replace(/\s+/g, " ").trim();
          if (cmd && cmd.length <= 220 && (section === "usage" || /docker|npm|pip|git clone|curl|brew/i.test(cmd))) {
            usageSteps.push(`실행 명령: ${cmd}`);
          }
        }
        continue;
      }

      if (inCodeBlock) {
        if (codeBuffer.length < 4 && line && !line.startsWith("#")) codeBuffer.push(line);
        continue;
      }

      if (/^#{1,4}\s+/.test(line)) {
        const heading = line.toLowerCase();
        if (/feature|highlight|capabilit|what it does|주요 기능|특징/.test(heading)) {
          section = "features";
        } else if (/install|usage|quick start|getting started|deploy|docker|setup|사용|설치/.test(heading)) {
          section = "usage";
        } else {
          section = "other";
        }
        continue;
      }

      if (/^[-*+]\s+/.test(line) && features.length < 5 && (section === "features" || section === "intro")) {
        const cleaned = stripMarkdownNoise(line);
        if (cleaned.length >= 6 && !/^http/i.test(cleaned)) {
          features.push(cleaned.slice(0, 140));
        }
      } else if ((section === "usage") && line.length >= 8 && !line.startsWith("<") && usageSteps.length < 5) {
        const cleaned = stripMarkdownNoise(line);
        if (cleaned.length >= 8) usageSteps.push(cleaned.slice(0, 160));
      }
    }
  }

  return { features, usageSteps };
}

function buildFallbackDetails(repo, scored) {
  const parsed = extractReadmeSummary(repo.readmeSnippet || "");
  const hasDocker =
    (repo.topics || []).includes("docker") ||
    `${repo.description || ""} ${repo.readmeSnippet || ""}`.toLowerCase().includes("docker");

  const features =
    parsed.features.length > 0
      ? parsed.features
      : [
          `${repo.language || "오픈소스"} 기반 ${scored.category} 전문 솔루션`,
          `GitHub 스타 ★${Number(repo.stars || 0).toLocaleString()} 검증 프로젝트`,
          hasDocker ? "Docker / 컨테이너 기반 자가 호스팅 배포 지원" : "오픈소스 소스코드 및 릴리스 패키지 제공",
        ];

  const usageSteps =
    parsed.usageSteps.length > 0
      ? parsed.usageSteps
      : [
          `1. 저장소(${repo.fullName}) 접속 후 최신 릴리스 및 환경변수(.env) 확인`,
          hasDocker
            ? "2. docker-compose.yml을 DS1019+ Portainer Stacks에 등록 및 포트/볼륨 매핑 후 배포"
            : "2. 공식 설치 명령 또는 바이너리로 실행 후 웹 UI/CLI 연결",
          "3. 필요 시 NPM 역방향 프록시 서브도메인 연결 및 즐겨찾기 추가",
        ];

  return { features, usageSteps };
}

function buildHeuristicItem(repo, scored) {
  const desc = (repo.description || "GitHub 인기 오픈소스 프로젝트").trim();
  const kws = scored.matchedKeywords.length > 0 ? scored.matchedKeywords.slice(0, 4).join(", ") : "인기 트렌딩";
  let prefix = `Gemini 확장 추천 트랙(${scored.category})으로 선정되었습니다.`;
  if (scored.trackType === "nas-match") {
    prefix = `DS1019+/DS920+ 성향(${scored.category})과 키워드(${kws})가 일치합니다.`;
  } else if (scored.trackType === "youtube-pick") {
    prefix = repo.youtubeSource
      ? `YouTube '${repo.youtubeSource.channelName}' 영상(${repo.youtubeSource.videoTitle})에서 소개된 GitHub 앱입니다.`
      : `유튜브 테크/홈랩 커뮤니티 추천 기반(${scored.category})으로 선정되었습니다.`;
  }

  const { features, usageSteps } = buildFallbackDetails(repo, scored);

  return {
    fullName: repo.fullName || repo.full_name,
    htmlUrl: repo.htmlUrl || repo.html_url,
    homepage: repo.homepage || "",
    description: desc,
    language: repo.language || "Unknown",
    stars: Number(repo.stars ?? repo.stargazers_count ?? 0),
    topics: Array.isArray(repo.topics) ? repo.topics.slice(0, 8) : [],
    category: scored.category,
    trackType: scored.trackType,
    aiScore: scored.score,
    summaryKo: `${desc}`,
    fitReasonKo: prefix,
    deployHint:
      (repo.topics || []).includes("docker") || desc.toLowerCase().includes("docker")
        ? "Docker Compose 스택으로 DS1019+ Portainer 배포 적합"
        : "GitHub 릴리스/소스 확인 후 컨테이너 또는 로컬 도구로 활용",
    features,
    usageSteps,
    youtubeSource: repo.youtubeSource || null,
    curatorMode: "heuristic-fallback",
  };
}

async function callGeminiCurator(candidates, apiKey, model, fetchImpl) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const compact = candidates.slice(0, 35).map((c) => ({
    fullName: c.fullName,
    stars: c.stars,
    language: c.language,
    topics: c.topics.slice(0, 6),
    description: (c.description || "").slice(0, 220),
    readmeSnippet: (c.readmeSnippet || "").slice(0, 400),
    youtubeVideo: c.youtubeSource?.videoTitle || "",
    heuristicCategory: c.heuristic.category,
    heuristicScore: c.heuristic.score,
  }));

  const prompt = [
    "당신은 Synology DS1019+/DS920+ 홈랩 운영자를 위한 GitHub 오픈소스 큐레이터입니다.",
    "아래 후보 저장소들을 분석해 JSON 객체 { \"items\": [...] }만 반환하세요.",
    "필수 필드: fullName, category, trackType('nas-match' | 'gemini-expand' | 'youtube-pick'), aiScore(0~100 정수), summaryKo(한국어 2~3문장), fitReasonKo(추천 이유 1~2문장), deployHint(DS1019+ 활용 팁 1문장), features(핵심 기능 한국어 배열 3~4개), usageSteps(설치 및 사용 방법 단계 배열 3~4개).",
    JSON.stringify(compact),
  ].join("\n\n");

  const resp = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Gemini HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }

  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const parsed = extractJsonObject(text);
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error("Gemini returned non-JSON or missing items array");
  }
  return parsed.items;
}

/**
 * Select up to perCategoryCount repositories per category balanced across NAS, Gemini, and YouTube tracks.
 */
function selectBalancedPerCategory(scoredList, perCategoryCount = 5, maxItems = 50) {
  const byCategory = new Map();
  for (const repo of scoredList) {
    const cat = repo.heuristic.category || "기타 오픈소스";
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    const arr = byCategory.get(cat);
    if (arr.length < perCategoryCount) {
      arr.push(repo);
    }
  }

  const selected = [];
  for (let round = 0; round < perCategoryCount; round++) {
    for (const arr of byCategory.values()) {
      if (arr[round]) selected.push(arr[round]);
    }
  }
  return selected.slice(0, maxItems);
}

/**
 * Rank and enrich candidate GitHub repositories using NAS heuristics, YouTube picks, and Gemini AI.
 */
export async function curateRepositories(
  candidates,
  prefs = DEFAULT_PREFERENCES,
  feedback = {},
  options = {}
) {
  const scoredList = [];
  for (const raw of candidates) {
    const repo = {
      ...raw,
      fullName: raw.fullName || raw.full_name,
      htmlUrl: raw.htmlUrl || raw.html_url,
      stars: Number(raw.stars ?? raw.stargazers_count ?? 0),
      topics: Array.isArray(raw.topics) ? raw.topics : [],
    };
    const heuristic = scoreRepoHeuristic(repo, prefs, feedback);
    if (heuristic.excluded) continue;
    if (repo.suggestedCategory && heuristic.category === "기타 오픈소스") {
      heuristic.category = repo.suggestedCategory;
      heuristic.trackType = repo.suggestedTrackType || heuristic.trackType;
    }
    scoredList.push({ ...repo, heuristic });
  }

  scoredList.sort((a, b) => b.heuristic.score - a.heuristic.score || b.stars - a.stars);
  const perCategory = Number(prefs.perCategoryCount ?? 5);
  const maxItems = Number(prefs.maxItemsPerDay ?? 50);
  const pool = selectBalancedPerCategory(scoredList, perCategory, maxItems);

  const apiKey = options.geminiApiKey ?? process.env.GEMINI_API_KEY ?? "";
  const primaryModel = options.geminiModel ?? process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
  const fetchImpl = options.fetchImpl ?? fetch;

  let aiByName = new Map();
  let usedModel = null;

  if (apiKey && pool.length > 0) {
    const modelsToTry = [primaryModel];
    if (primaryModel !== "gemini-flash-latest") modelsToTry.push("gemini-flash-latest");

    for (const model of modelsToTry) {
      try {
        const aiItems = await callGeminiCurator(pool, apiKey, model, fetchImpl);
        aiByName = new Map(aiItems.map((item) => [item.fullName, item]));
        usedModel = model;
        break;
      } catch (err) {
        console.warn(`[gemini-curator] ${model} failed: ${err.message}`);
      }
    }
  }

  const enriched = pool.map((repo) => {
    const base = buildHeuristicItem(repo, repo.heuristic);
    const ai = aiByName.get(repo.fullName);
    if (!ai) return base;
    return {
      ...base,
      category: ai.category || base.category,
      trackType: ["nas-match", "gemini-expand", "youtube-pick"].includes(ai.trackType) ? ai.trackType : base.trackType,
      aiScore: Number.isFinite(Number(ai.aiScore)) ? Math.max(0, Math.min(100, Number(ai.aiScore))) : base.aiScore,
      summaryKo: ai.summaryKo || base.summaryKo,
      fitReasonKo: ai.fitReasonKo || base.fitReasonKo,
      deployHint: ai.deployHint || base.deployHint,
      features: Array.isArray(ai.features) && ai.features.length > 0 ? ai.features : base.features,
      usageSteps: Array.isArray(ai.usageSteps) && ai.usageSteps.length > 0 ? ai.usageSteps : base.usageSteps,
      curatorMode: "gemini",
      curatorModel: usedModel,
    };
  });

  enriched.sort((a, b) => b.aiScore - a.aiScore || b.stars - a.stars);
  return enriched;
}
