import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PREFERENCES, scoreRepoHeuristic, buildGitHubSearchQueries } from "../src/lib/profile.js";
import { curateRepositories } from "../src/lib/gemini-curator.js";

test("ranks NAS-aligned self-hosted engineering/docker repo above unrelated game repo", () => {
  const nasRepo = {
    fullName: "example/cad-ocr-docker",
    description: "Self-hosted P&ID CAD PDF OCR viewer with Docker Compose and PWA",
    topics: ["docker", "self-hosted", "ocr", "pdf", "pwa"],
    stars: 4200,
    language: "TypeScript",
  };
  const gameRepo = {
    fullName: "example/retro-3d-shooter",
    description: "3D Vulkan game engine for Windows",
    topics: ["gamedev", "vulkan"],
    stars: 9000,
    language: "C++",
  };

  const s1 = scoreRepoHeuristic(nasRepo, DEFAULT_PREFERENCES, {});
  const s2 = scoreRepoHeuristic(gameRepo, DEFAULT_PREFERENCES, {});
  assert.ok(s1.score > s2.score);
  assert.equal(s1.trackType, "nas-match");
});

test("excludes downvoted repositories and generates valid search queries", () => {
  const repo = {
    fullName: "noise/spam-repo",
    description: "Docker self-hosted dashboard",
    topics: ["docker"],
    stars: 5000,
  };
  const scored = scoreRepoHeuristic(repo, DEFAULT_PREFERENCES, {
    "noise/spam-repo": { vote: "down" },
  });
  assert.equal(scored.excluded, true);

  const queries = buildGitHubSearchQueries(DEFAULT_PREFERENCES, "2026-11-24");
  assert.ok(queries.length >= 4);
  assert.ok(queries.some((q) => q.query.includes("docker") || q.query.includes("self-hosted")));
});

test("falls back cleanly when Gemini API fails or key is absent", async () => {
  const candidates = [
    {
      fullName: "example/n8n-mcp-bridge",
      description: "MCP server bridge for n8n workflow automation",
      topics: ["n8n", "mcp", "automation"],
      stars: 1850,
      language: "TypeScript",
      htmlUrl: "https://github.com/example/n8n-mcp-bridge",
    },
  ];
  const result = await curateRepositories(candidates, DEFAULT_PREFERENCES, {}, {
    geminiApiKey: "fake-key",
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "unavailable" }),
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].curatorMode, "heuristic-fallback");
  assert.ok(result[0].summaryKo.length > 0);
  assert.ok(result[0].fitReasonKo.length > 0);
});

test("uses Gemini JSON response and x-goog-api-key header when available", async () => {
  let capturedHeaders = null;
  let capturedUrl = null;
  const candidates = [
    {
      fullName: "example/homelab-monitor",
      description: "Lightweight Docker & Synology NAS monitoring dashboard",
      topics: ["docker", "monitoring", "self-hosted"],
      stars: 2400,
      language: "Go",
      htmlUrl: "https://github.com/example/homelab-monitor",
    },
  ];

  const result = await curateRepositories(candidates, DEFAULT_PREFERENCES, {}, {
    geminiApiKey: "secret-gemini-key",
    geminiModel: "gemini-2.5-flash",
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          fullName: "example/homelab-monitor",
                          category: "자동화·워크플로우·모니터링",
                          trackType: "nas-match",
                          aiScore: 95,
                          summaryKo: "시놀로지 NAS와 Docker 컨테이너 상태를 실시간으로 시각화하는 경량 대시보드입니다.",
                          fitReasonKo: "DS1019+/DS920+의 Grafana·Glances 모니터링 환경과 바로 연동됩니다.",
                          deployHint: "docker-compose로 포트 매핑만 추가하면 즉시 배포 가능",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    },
  });

  assert.ok(!capturedUrl.includes("key="));
  assert.equal(capturedHeaders["x-goog-api-key"], "secret-gemini-key");
  assert.equal(result[0].curatorMode, "gemini");
  assert.equal(result[0].aiScore, 95);
  assert.match(result[0].summaryKo, /시놀로지 NAS/);
});
