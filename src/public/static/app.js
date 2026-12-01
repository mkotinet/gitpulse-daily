const APP_VERSION = "1.0.0";

const state = {
  edition: null,
  dates: [],
  activeDate: "",
  activeTrack: "all",
  activeCategory: "all",
  searchQuery: "",
  selectedRepo: null,
  adminToken: localStorage.getItem("gitpulse_admin_token") || "",
  topbarCollapsed: localStorage.getItem("app_topbar_collapsed") === "1",
  filtersCollapsed: window.innerWidth <= 768,
  deferredPrompt: null,
  lastKstDate: getKSTDateString(),
};

function getKSTDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = Object.create(null);
  for (const p of parts) if (p.type !== "literal") map[p.type] = p.value;
  return `${map.year}-${map.month}-${map.day}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add("hidden"), 2800);
}

function isServerVersionNewer(serverVer, clientVer) {
  const s = String(serverVer || "").split(".").map(Number);
  const c = String(clientVer || "").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((s[i] || 0) > (c[i] || 0)) return true;
    if ((s[i] || 0) < (c[i] || 0)) return false;
  }
  return false;
}

async function forcePageReload(newVersion) {
  const guardKey = `auto_reload_to_${newVersion}`;
  const lastTry = Number(sessionStorage.getItem(guardKey) || 0);
  if (Date.now() - lastTry < 60_000) return;
  sessionStorage.setItem(guardKey, String(Date.now()));
  showToast(`🚀 새 버전(v${newVersion})으로 업데이트되었습니다. 최신 화면으로 새로고침합니다...`);
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  const url = new URL(window.location.href);
  url.searchParams.set("_v", newVersion);
  url.searchParams.set("_t", String(Date.now()));
  window.location.replace(url.toString());
}

async function checkAppVersionUpdate() {
  try {
    const resp = await fetch(`/api/version?_t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) return;
    const meta = await resp.json();
    if (isServerVersionNewer(meta.version, APP_VERSION)) {
      await forcePageReload(meta.version);
      return;
    }
    checkWhatsNewPopup(meta);
  } catch {
    // Keep silent offline
  }
}

function checkWhatsNewPopup(meta) {
  const dismissed = localStorage.getItem("dismissed_update_version");
  if (dismissed === APP_VERSION) return;
  const dialog = document.getElementById("modalWhatsNew");
  if (!dialog || dialog.open) return;
  document.getElementById("whatsNewVersionBadge").textContent = `v${meta.version || APP_VERSION}`;
  document.getElementById("whatsNewSummary").textContent = meta.releaseNotes || "";
  const container = document.getElementById("whatsNewFeatures");
  container.innerHTML = (meta.features || [])
    .map(
      (f) => `<div class="whatsnew-card"><strong>${escapeHtml(f.icon)} ${escapeHtml(f.title)}</strong><div class="muted">${escapeHtml(f.desc)}</div></div>`
    )
    .join("");
  setTimeout(() => {
    if (!dialog.open) dialog.showModal();
  }, 600);
}

async function checkDateTransition() {
  const currentKst = getKSTDateString();
  if (currentKst !== state.lastKstDate) {
    state.lastKstDate = currentKst;
    await loadDatesAndEdition("latest");
    if (Notification?.permission === "granted") {
      new Notification("🌙 GitPulse Daily 00:00 브리핑", {
        body: `${currentKst} 오늘의 맞춤 GitHub 앱 스냅샷이 도착했습니다!`,
        icon: "/icons/icon-192.png",
      });
    }
  }
}

async function loadDatesAndEdition(targetDate = "latest") {
  try {
    const datesResp = await fetch("/api/editions");
    if (datesResp.ok) {
      const data = await datesResp.json();
      state.dates = data.dates || [];
      renderDateSelect();
    }
    const edResp = await fetch(`/api/editions/${encodeURIComponent(targetDate)}`);
    if (!edResp.ok) throw new Error("로드 실패");
    state.edition = await edResp.json();
    state.activeDate = state.edition.date || getKSTDateString();
    renderDateSelect();
    renderCategoryChips();
    renderCards();
    updateSummaryBadge();
  } catch {
    showToast("데이터를 불러오지 못했습니다. 잠시 후 다시 시도하세요.");
  }
}

function renderDateSelect() {
  const sel = document.getElementById("dateSelect");
  if (!sel) return;
  const list = state.dates.length > 0 ? state.dates : [state.activeDate || getKSTDateString()];
  sel.innerHTML = list
    .map((d) => `<option value="${escapeHtml(d)}"${d === state.activeDate ? " selected" : ""}>${escapeHtml(d)} (00:00 KST)</option>`)
    .join("");
}

function getFilteredItems() {
  const items = state.edition?.items || [];
  const fb = state.edition?.feedback || {};
  const q = state.searchQuery.trim().toLowerCase();

  return items.filter((item) => {
    const itemFb = fb[item.fullName];
    if (itemFb?.vote === "down") return false;
    if (state.activeTrack === "nas-match" && item.trackType !== "nas-match") return false;
    if (state.activeTrack === "gemini-expand" && item.trackType !== "gemini-expand") return false;
    if (state.activeTrack === "bookmarked" && !itemFb?.bookmarked) return false;
    if (state.activeCategory !== "all" && item.category !== state.activeCategory) return false;
    if (q) {
      const hay = `${item.fullName} ${item.category} ${item.language} ${item.summaryKo} ${item.fitReasonKo}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderCategoryChips() {
  const wrap = document.getElementById("categoryChips");
  if (!wrap) return;
  const cats = new Set(["all"]);
  for (const item of state.edition?.items || []) {
    if (item.category) cats.add(item.category);
  }
  wrap.innerHTML = Array.from(cats)
    .map((cat) => {
      const label = cat === "all" ? "전체 카테고리" : cat;
      const cls = state.activeCategory === cat ? "chip-btn active" : "chip-btn";
      return `<button type="button" class="${cls}" data-action="set-category" data-category="${escapeHtml(cat)}">${escapeHtml(label)}</button>`;
    })
    .join("");
}

function renderCards() {
  const grid = document.getElementById("cardsGrid");
  const items = getFilteredItems();
  const fb = state.edition?.feedback || {};
  const egoCount = (state.edition?.items || []).filter((i) => i.snapshotSource === "ego-browser").length;
  const totalCount = (state.edition?.items || []).length;

  document.getElementById("editionMetaText").textContent =
    `📅 ${state.edition?.date || getKSTDateString()} · 상태: ${state.edition?.status || "ready"} (${state.edition?.mode || "hybrid"})`;
  document.getElementById("snapshotStatsText").textContent =
    `표시 ${items.length}/${totalCount}개 · ego-browser 실사 ${egoCount}건`;

  if (items.length === 0) {
    grid.innerHTML = `<div class="repo-card"><div class="card-body"><p class="muted">조건에 맞는 스냅샷이 없습니다. 검색어를 비우거나 관리자 메뉴에서 즉시 생성해 보세요.</p></div></div>`;
    return;
  }

  grid.innerHTML = items
    .map((item) => {
      const itemFb = fb[item.fullName] || {};
      const isEgo = item.snapshotSource === "ego-browser";
      const thumb = item.snapshotUrl
        ? `<img class="card-thumb" src="${escapeHtml(item.snapshotUrl)}" alt="${escapeHtml(item.fullName)} 스냅샷" loading="lazy">`
        : `<div class="card-thumb-fallback">${escapeHtml(item.fullName)}</div>`;
      const trackTag = item.trackType === "nas-match" ? "⭐ NAS 유사" : "✨ Gemini 추천";

      return `
        <article class="repo-card" data-repo="${escapeHtml(item.fullName)}">
          <div class="card-thumb-wrap" data-action="open-detail" data-repo="${escapeHtml(item.fullName)}">
            ${thumb}
            <span class="source-badge ${isEgo ? "source-ego" : "source-api"}">${isEgo ? "🖥️ ego-browser 실사" : "⚡ API 프리뷰"}</span>
            <span class="score-badge">${escapeHtml(item.aiScore ?? 85)}점</span>
          </div>
          <div class="card-body">
            <div class="card-title-row">
              <h3 class="card-title">${escapeHtml(item.fullName)}</h3>
            </div>
            <div class="card-meta">
              <span>${escapeHtml(trackTag)}</span>
              <span>· ${escapeHtml(item.category)}</span>
              <span>· ★ ${Number(item.stars || 0).toLocaleString()}</span>
              <span>· ${escapeHtml(item.language || "N/A")}</span>
            </div>
            <p class="card-summary">${escapeHtml(item.summaryKo || item.description)}</p>
            <p class="card-fit">${escapeHtml(item.fitReasonKo || "")}</p>
            <div class="card-actions">
              <button type="button" class="btn-sm" data-action="vote" data-vote="up" data-repo="${escapeHtml(item.fullName)}">${itemFb.vote === "up" ? "👍 관심됨" : "👍 관심"}</button>
              <button type="button" class="btn-sm" data-action="vote" data-vote="bookmark" data-repo="${escapeHtml(item.fullName)}">${itemFb.bookmarked ? "🔖 저장됨" : "🔖 저장"}</button>
              <button type="button" class="btn-sm" data-action="vote" data-vote="down" data-repo="${escapeHtml(item.fullName)}">👎 제외</button>
              <button type="button" class="btn-sm" data-action="open-detail" data-repo="${escapeHtml(item.fullName)}">상세</button>
            </div>
          </div>
        </article>`;
    })
    .join("");
}

function openDetail(repoFullName) {
  const item = (state.edition?.items || []).find((i) => i.fullName === repoFullName);
  if (!item) return;
  state.selectedRepo = item;

  const html = `
    ${item.snapshotUrl ? `<img class="card-thumb" style="border-radius:10px;margin-bottom:10px;" src="${escapeHtml(item.snapshotUrl)}" alt="${escapeHtml(item.fullName)}">` : ""}
    <h3 style="margin:0 0 6px;">${escapeHtml(item.fullName)}</h3>
    <p class="muted">★ ${Number(item.stars || 0).toLocaleString()} · ${escapeHtml(item.language)} · ${escapeHtml(item.category)}</p>
    <p>${escapeHtml(item.summaryKo || item.description)}</p>
    <p class="card-fit">${escapeHtml(item.fitReasonKo || "")}</p>
    <p class="muted">🐳 <strong>활용 팁:</strong> ${escapeHtml(item.deployHint || "")}</p>
  `;

  if (window.innerWidth <= 768) {
    document.getElementById("detailSheetBody").innerHTML = html;
    document.getElementById("detailSheetActions").innerHTML = `
      <a class="btn-primary" style="text-decoration:none;display:inline-flex;align-items:center;" href="${escapeHtml(item.htmlUrl)}" target="_blank" rel="noopener noreferrer">GitHub 열기 ↗</a>
      <button type="button" class="btn-ghost" data-action="close-detail">닫기</button>
    `;
    document.getElementById("detailSheetBackdrop").classList.remove("hidden");
    document.getElementById("detailSheet").classList.remove("hidden");
  } else {
    document.getElementById("desktopInspectorBody").innerHTML = `
      ${html}
      <div style="margin-top:12px;">
        <a class="btn-primary" style="text-decoration:none;display:inline-flex;align-items:center;" href="${escapeHtml(item.htmlUrl)}" target="_blank" rel="noopener noreferrer">GitHub 열기 ↗</a>
      </div>
    `;
    document.getElementById("desktopInspector").classList.remove("hidden");
  }
}

function closeDetail() {
  document.getElementById("detailSheetBackdrop").classList.add("hidden");
  document.getElementById("detailSheet").classList.add("hidden");
  document.getElementById("desktopInspector").classList.add("hidden");
}

function applyTopbarState() {
  const topbar = document.getElementById("topbar");
  const summary = document.getElementById("collapsedSummary");
  if (state.topbarCollapsed) {
    topbar.classList.add("hidden");
    summary.classList.remove("hidden");
  } else {
    topbar.classList.remove("hidden");
    summary.classList.add("hidden");
  }
  localStorage.setItem("app_topbar_collapsed", state.topbarCollapsed ? "1" : "0");
}

function updateSummaryBadge() {
  const badge = document.getElementById("collapsedQueryBadge");
  if (!badge) return;
  const parts = [state.activeDate || getKSTDateString()];
  if (state.activeTrack !== "all") parts.push(state.activeTrack);
  if (state.searchQuery.trim()) parts.push(`"${state.searchQuery.trim()}"`);
  badge.textContent = parts.join(" · ");
}

function updateFiltersState(collapsed) {
  state.filtersCollapsed = collapsed;
  const panel = document.getElementById("topbarCollapsibleFilters");
  if (window.innerWidth <= 768) {
    panel.classList.toggle("mobile-collapsed", collapsed);
  } else {
    panel.classList.remove("mobile-collapsed");
  }
}

function toggleFullscreen(forceExit = false) {
  const isZen = document.body.classList.contains("zen-fullscreen");
  const next = forceExit ? false : !isZen;
  document.body.classList.toggle("zen-fullscreen", next);
  document.getElementById("btnExitFullscreen").classList.toggle("hidden", !next);
}

async function openSettingsModal() {
  const dialog = document.getElementById("modalSettings");
  try {
    const resp = await fetch("/api/preferences");
    if (resp.ok) {
      const prefs = await resp.json();
      document.getElementById("prefSummaryText").textContent =
        `NAS 유사 ${Math.round((prefs.nasWeight || 0.7) * 100)}% · Gemini 확장 ${Math.round((prefs.geminiWeight || 0.3) * 100)}% · 매일 00:00 KST 발행`;
      document.getElementById("trackListPreview").innerHTML = (prefs.tracks || [])
        .map((t) => `<div class="track-row"><span>${escapeHtml(t.name)}</span><span>${t.trackType === "nas-match" ? "⭐ NAS" : "✨ Gemini"}</span></div>`)
        .join("");
    }
  } catch {}
  document.getElementById("adminAuthBox").classList.toggle("hidden", Boolean(state.adminToken));
  document.getElementById("adminControls").classList.toggle("hidden", !state.adminToken);
  dialog.showModal();
}

async function handleAction(action, el) {
  if (action === "toggle-topbar") {
    state.topbarCollapsed = !state.topbarCollapsed;
    applyTopbarState();
  } else if (action === "toggle-filters") {
    updateFiltersState(!state.filtersCollapsed);
  } else if (action === "toggle-fullscreen") {
    toggleFullscreen(false);
  } else if (action === "exit-fullscreen") {
    toggleFullscreen(true);
  } else if (action === "set-track") {
    state.activeTrack = el.dataset.track || "all";
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.track === state.activeTrack));
    updateSummaryBadge();
    renderCards();
  } else if (action === "set-category") {
    state.activeCategory = el.dataset.category || "all";
    renderCategoryChips();
    renderCards();
  } else if (action === "open-detail") {
    openDetail(el.dataset.repo);
  } else if (action === "close-detail") {
    closeDetail();
  } else if (action === "vote") {
    const repoFullName = el.dataset.repo;
    const vote = el.dataset.vote;
    const resp = await fetch("/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName, vote }),
    });
    if (resp.ok) {
      const json = await resp.json();
      if (state.edition) state.edition.feedback = json.feedback;
      renderCards();
      showToast(vote === "down" ? "추천 목록에서 제외했습니다." : "성향 피드백이 반영되었습니다.");
    }
  } else if (action === "open-settings") {
    await openSettingsModal();
  } else if (action === "close-settings") {
    document.getElementById("modalSettings").close();
  } else if (action === "admin-login") {
    const pin = document.getElementById("adminPinInput").value;
    const resp = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    if (resp.ok) {
      const data = await resp.json();
      state.adminToken = data.token;
      localStorage.setItem("gitpulse_admin_token", data.token);
      document.getElementById("adminAuthBox").classList.add("hidden");
      document.getElementById("adminControls").classList.remove("hidden");
      showToast("관리자 인증 완료");
    } else {
      showToast("PIN이 일치하지 않습니다.");
    }
  } else if (action === "run-now") {
    showToast("GitHub + Gemini 스냅샷 생성 중...");
    const resp = await fetch("/api/admin/run-now", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${state.adminToken}`,
      },
      body: JSON.stringify({ date: state.activeDate || getKSTDateString() }),
    });
    if (resp.status === 401) {
      state.adminToken = "";
      localStorage.removeItem("gitpulse_admin_token");
      document.getElementById("adminAuthBox").classList.remove("hidden");
      document.getElementById("adminControls").classList.add("hidden");
      showToast("인증이 만료되었습니다.");
      return;
    }
    if (resp.ok) {
      document.getElementById("modalSettings").close();
      await loadDatesAndEdition("latest");
      showToast("✅ 최신 스냅샷 생성·발행 완료");
    }
  } else if (action === "dismiss-whats-new") {
    localStorage.setItem("dismissed_update_version", APP_VERSION);
    document.getElementById("modalWhatsNew").close();
  } else if (action === "enable-notify") {
    if (!("Notification" in window)) {
      showToast("이 브라우저는 웹 알림을 지원하지 않습니다.");
      return;
    }
    const perm = await Notification.requestPermission();
    showToast(perm === "granted" ? "🔔 매일 00:00 KST 알림이 활성화되었습니다." : "알림 권한이 거부되었습니다.");
  } else if (action === "install-pwa" && state.deferredPrompt) {
    state.deferredPrompt.prompt();
    state.deferredPrompt = null;
    document.getElementById("btnInstallPwa").classList.add("hidden");
  }
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  handleAction(btn.dataset.action, btn);
});

document.getElementById("searchInput").addEventListener("input", (e) => {
  state.searchQuery = e.target.value;
  updateSummaryBadge();
  renderCards();
});

document.getElementById("searchInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && window.innerWidth <= 768) {
    e.target.blur();
    updateFiltersState(true);
  }
});

document.getElementById("dateSelect").addEventListener("change", (e) => {
  loadDatesAndEdition(e.target.value);
});

document.addEventListener("keydown", (e) => {
  if (e.altKey && e.key.toLowerCase() === "h") {
    e.preventDefault();
    state.topbarCollapsed = !state.topbarCollapsed;
    applyTopbarState();
  } else if (e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    toggleFullscreen(false);
  } else if (e.key === "]" && window.innerWidth > 768) {
    document.getElementById("desktopInspector").classList.toggle("hidden");
  } else if (e.key === "Escape") {
    toggleFullscreen(true);
    closeDetail();
  }
});

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  document.getElementById("btnInstallPwa").classList.remove("hidden");
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    checkDateTransition();
    checkAppVersionUpdate();
  }
});
window.addEventListener("pageshow", () => {
  checkDateTransition();
  checkAppVersionUpdate();
});
window.addEventListener("focus", () => checkDateTransition());

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

document.addEventListener("DOMContentLoaded", async () => {
  applyTopbarState();
  updateFiltersState(window.innerWidth <= 768);
  await loadDatesAndEdition("latest");
  setTimeout(checkAppVersionUpdate, 1200);
  setInterval(checkDateTransition, 60_000);
});
