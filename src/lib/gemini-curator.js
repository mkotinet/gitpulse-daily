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

function buildHeuristicItem(repo, scored) {
  const desc = (repo.description || "GitHub 인기 오픈소스 프로젝트").trim();
  const kws = scored.matchedKeywords.length > 0 ? scored.matchedKeywords.slice(0, 4).join(", ") : "인기 트렌딩";
  const prefix =
    scored.trackType === "nas-match"
      ? `DS1019+/DS920+ 성향(${scored.category})과 키워드(${kws})가 일치합니다.`
      : `Gemini 확장 추천 트랙(${scored.category})으로 선정되었습니다.`;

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
    curatorMode: "heuristic-fallback",
  };
}

async function callGeminiCurator(candidates, prefs, apiKey, model, fetchImpl) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const compact = candidates.slice(0, 25).map((c) => ({
    fullName: c.fullName,
    stars: c.stars,
    language: c.language,
    topics: c.topics.slice(0, 6),
    description: (c.description || "").slice(0, 220),
    readmeSnippet: (c.readmeSnippet || "").slice(0, 350),
    heuristicCategory: c.heuristic.category,
    heuristicScore: c.heuristic.score,
  }));

  const prompt = [
    "당신은 Synology DS1019+/DS920+ 홈랩 운영자를 위한 GitHub 오픈소스 큐레이터입니다.",
    "사용자 NAS에는 엔지니어링(CAD/P&ID/PDF/OCR), 자동화(n8n/Grafana/Dozzle), 보안(NPM/Authelia/백업), 미디어(Plex/yt-dlp/Aria2/사진동기화), AI·RAG(LawFinder/Gemini/PWA), Portainer 앱이 운영 중입니다.",
    "아래 후보 저장소들을 분석해 각 저장소마다 JSON 객체 배열 { \"items\": [...] }만 반환하세요.",
    "필수 필드: fullName, category(사용자 6대 NAS 트랙 또는 Gemini 3대 확장 트랙 중 택1), trackType('nas-match' | 'gemini-expand'), aiScore(0~100 정수), summaryKo(한국어 핵심 2~3문장), fitReasonKo(왜 이 사용자 성향에 맞는지 1~2문장), deployHint(DS1019+ Portainer 또는 Mac 활용 팁 1문장).",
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
 * Rank and enrich candidate GitHub repositories using NAS heuristics and Gemini AI.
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
    scoredList.push({ ...repo, heuristic });
  }

  scoredList.sort((a, b) => b.heuristic.score - a.heuristic.score || b.stars - a.stars);
  const limit = Number(prefs.maxItemsPerDay ?? 15);
  const pool = scoredList.slice(0, Math.max(limit, 25));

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
        const aiItems = await callGeminiCurator(pool, prefs, apiKey, model, fetchImpl);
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
      trackType: ai.trackType === "nas-match" || ai.trackType === "gemini-expand" ? ai.trackType : base.trackType,
      aiScore: Number.isFinite(Number(ai.aiScore)) ? Math.max(0, Math.min(100, Number(ai.aiScore))) : base.aiScore,
      summaryKo: ai.summaryKo || base.summaryKo,
      fitReasonKo: ai.fitReasonKo || base.fitReasonKo,
      deployHint: ai.deployHint || base.deployHint,
      curatorMode: "gemini",
      curatorModel: usedModel,
    };
  });

  enriched.sort((a, b) => b.aiScore - a.aiScore || b.stars - a.stars);
  return enriched.slice(0, limit);
}
