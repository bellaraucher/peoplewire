// Shared front-end helpers: layout, auth state, API calls, person rendering.
const PW = (() => {
  const BRAND = "PeopleWire";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (n) => (n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : String(n));
  const flag = (cc) => (cc && cc.length === 2 ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 127397 + c.charCodeAt(0))) : "");
  const initials = (name) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const avatar = (name) => `<div class="avatar" style="background:hsl(${hue(name)} 55% 50%)">${esc(initials(name))}</div>`;
  const safeUrl = (u) => {
    if (!u) return null;
    const url = /^https?:\/\//i.test(u) ? u : "https://" + u.replace(/^@/, "");
    try { const p = new URL(url); return p.protocol.startsWith("http") ? p.href : null; } catch { return null; }
  };

  // ---- Auth state ----
  const getAccount = () => { try { return JSON.parse(localStorage.getItem("pw_account")); } catch { return null; } };
  const setAccount = (a) => (a ? localStorage.setItem("pw_account", JSON.stringify(a)) : localStorage.removeItem("pw_account"));
  const apiKey = () => getAccount()?.apiKey || null;

  // ---- API ----
  async function request(url, { method = "GET", body, key } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (key) headers["X-Api-Key"] = key;
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({ status: "error", message: "Unexpected server response." }));
    if (!res.ok || data.status === "error") {
      const err = new Error(data.message || `Request failed (${res.status})`);
      err.code = data.code; err.status = res.status;
      if (data.code === "apiKeyInvalid") setAccount(null);
      throw err;
    }
    return data;
  }
  // Uses the logged-in user's key against /v1, or the rate-limited public demo endpoints.
  const api = {
    people: (params) => { const q = new URLSearchParams(params).toString(); return apiKey() ? request(`/v1/people?${q}`, { key: apiKey() }) : request(`/api/demo/people?${q}`); },
    person: (id) => (apiKey() ? request(`/v1/people/${encodeURIComponent(id)}`, { key: apiKey() }) : request(`/api/demo/people/${encodeURIComponent(id)}`)),
    aiSearch: (query, limit = 12) => (apiKey() ? request(`/v1/ai/search`, { method: "POST", key: apiKey(), body: { query, limit } }) : request(`/api/demo/ai-search`, { method: "POST", body: { query } })),
    lookup: (name, context) => request(`/v1/public/lookup`, { method: "POST", key: apiKey(), body: { name, context } }),
    savePublic: (profile) => request(`/v1/public/save`, { method: "POST", key: apiKey(), body: { profile } }),
    facets: () => request(`/api/demo/facets`),
    status: () => request(`/api/status`),
    request,
  };

  // ---- Layout ----
  function layout() {
    const here = location.pathname.replace(/\.html$/, "").replace(/\/$/, "") || "/";
    const acct = getAccount();
    const link = (href, label) => `<a href="${href}" class="${here === href ? "active" : ""}">${label}</a>`;
    const header = document.getElementById("site-header");
    if (header) {
      header.className = "site-header";
      header.innerHTML = `<div class="container">
        <a class="logo" href="/"><span class="logo-mark">◎</span>${BRAND}</a>
        <nav class="nav" id="nav">${link("/explorer", "Explorer")}${link("/docs", "Documentation")}${link("/pricing", "Pricing")}${link("/docs#public-lookup", "Public Lookup")}</nav>
        <div class="nav-right">${acct
          ? `<a class="btn btn-ghost btn-sm" href="/account">Account</a><button class="btn btn-ghost btn-sm" id="logout">Log out</button>`
          : `<a class="btn btn-ghost btn-sm" href="/login">Log in</a><a class="btn btn-primary btn-sm" href="/register">Get API key</a>`}</div>
        <button class="menu-toggle" aria-label="Menu" onclick="document.getElementById('nav').classList.toggle('open')">☰</button>
      </div>`;
      document.getElementById("logout")?.addEventListener("click", () => { setAccount(null); location.href = "/"; });
    }
    const footer = document.getElementById("site-footer");
    if (footer) {
      footer.className = "site-footer";
      footer.innerHTML = `<div class="container">
        <div><a class="logo" href="/"><span class="logo-mark">◎</span>${BRAND}</a><p class="small" style="margin-top:10px;max-width:40ch">People intelligence for PR & marketing teams. Find the right journalists, creators and voices — and know how to reach them.</p></div>
        <nav><a href="/explorer">Explorer</a><a href="/docs">Docs</a><a href="/pricing">Pricing</a><a href="/register">Get API key</a><a href="/pricing#contact">Contact sales</a></nav>
        <div class="small">© ${new Date().getFullYear()} ${BRAND}. Sample data is fictional.</div>
      </div>`;
    }
  }

  // ---- Person rendering ----
  function personRow(p) {
    const m = p.match || {};
    const sub = [p.title, p.organization].filter(Boolean).join(" · ");
    return `<div class="person" data-id="${esc(p.id)}">
      ${avatar(p.name)}
      <div>
        <h4>${esc(p.name)} <span class="badge b-${esc(p.type)}">${esc(p.type)}</span>${p.source === "public_web" ? ` <span class="badge b-public">public web</span>` : ""}</h4>
        <div class="meta">${esc(sub)} · ${flag(p.location?.country)} ${esc(p.location?.city || "")}</div>
        <div class="tags">${(p.topics || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
        ${m.reason ? `<div class="reason">✦ ${esc(m.reason)}</div>` : ""}
      </div>
      <div class="score">${m.score != null ? `<b>${m.score}</b>match` : `<b>${fmt(p.audience?.followers)}</b>followers`}</div>
    </div>`;
  }

  function socialLinks(s = {}) {
    const items = [["x", "X", (v) => `https://x.com/${v.replace(/^@/, "")}`], ["linkedin", "LinkedIn"], ["instagram", "Instagram", (v) => `https://instagram.com/${v.replace(/^@/, "")}`],
      ["tiktok", "TikTok", (v) => `https://tiktok.com/${v.startsWith("@") ? v : "@" + v}`], ["youtube", "YouTube"], ["website", "Website"]];
    return items.filter(([k]) => s[k]).map(([k, label, toUrl]) => {
      const v = s[k];
      const url = safeUrl(/^https?:|\.[a-z]{2,}\//i.test(v) || !toUrl ? v : toUrl(v));
      return url ? `<a class="chip" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : `<span class="chip static">${label}: ${esc(v)}</span>`;
    }).join(" ");
  }

  function profileHtml(p, { publicProfile = false } = {}) {
    const a = p.audience || {};
    const activity = (p.recentActivity || []).map((r) => {
      const url = safeUrl(r.url);
      const head = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(r.headline)}</a>` : esc(r.headline);
      return `<li>${head} <span class="muted small">— ${esc(r.outlet || "")}${r.date ? ", " + esc(r.date) : ""}</span></li>`;
    }).join("");
    const pitch = (p.pitchAngles || p.contact?.pitchPreferences || []).map((x) => `<li>${esc(x)}</li>`).join("");
    const sources = (p.sources || []).map((s) => { const u = safeUrl(s.url); return u ? `<li><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(s.title || u)}</a></li>` : ""; }).join("");
    const loc = [p.location?.city, p.location?.country].filter(Boolean).join(", ");
    return `
      <div class="profile-head">${avatar(p.name || "?")}<div>
        <h2 style="margin:0">${esc(p.name)}</h2>
        <div class="muted">${esc([p.title, p.organization].filter(Boolean).join(" · "))}</div>
        <div style="margin-top:6px"><span class="badge b-${esc(p.type)}">${esc(p.type)}</span> ${p.source === "public_web" || publicProfile ? `<span class="badge b-public">public web</span>` : ""} ${loc ? `<span class="muted small">${flag(p.location?.country)} ${esc(loc)}</span>` : ""}</div>
      </div></div>
      ${p.match?.reason ? `<div class="alert alert-info">✦ ${esc(p.match.reason)}</div>` : ""}
      ${p.disambiguation ? `<div class="alert alert-info small">${esc(p.disambiguation)}</div>` : ""}
      <p>${esc(p.bio)}</p>
      ${!publicProfile && a.followers != null ? `<div class="kv"><div><b>${fmt(a.followers)}</b><span>Followers</span></div><div><b>${a.engagementRate ?? "—"}%</b><span>Engagement</span></div><div><b>${a.influenceScore ?? "—"}</b><span>Influence score</span></div></div>` : ""}
      ${publicProfile && p.confidence ? `<div class="small muted">Confidence: <b>${esc(p.confidence)}</b></div>` : ""}
      <div class="profile-section"><h4>Topics</h4><div class="tags">${(p.topics || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div></div>
      <div class="profile-section"><h4>Channels</h4>${socialLinks(p.socials) || '<span class="muted small">None listed</span>'}
        ${p.contact?.email ? `<div class="small" style="margin-top:8px">Email: <code>${esc(p.contact.email)}</code> · Prefers: ${esc(p.contact.preferredChannel || "—")}</div>` : ""}
        ${p.pressContact || p.contact?.pressContact ? `<div class="small" style="margin-top:8px">Press contact: ${esc(p.pressContact || p.contact.pressContact)}</div>` : ""}</div>
      ${pitch ? `<div class="profile-section"><h4>${publicProfile || p.source === "public_web" ? "Pitch angles" : "Pitch preferences"}</h4><ul>${pitch}</ul></div>` : ""}
      ${activity ? `<div class="profile-section"><h4>Recent activity</h4><ul>${activity}</ul></div>` : ""}
      ${sources ? `<div class="profile-section"><h4>Sources</h4><ul class="small">${sources}</ul></div>` : ""}
      <div class="small muted" style="margin-top:18px">ID: <code>${esc(p.id || "not saved")}</code>${p.updatedAt ? ` · Updated ${esc(p.updatedAt)}` : ""}</div>`;
  }

  function modal(html) {
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><button class="close" aria-label="Close">✕</button>${html}</div>`;
    const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => e.key === "Escape" && close();
    bg.addEventListener("click", (e) => { if (e.target === bg || e.target.classList.contains("close")) close(); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(bg);
    return { el: bg.querySelector(".modal"), close };
  }

  // Click handler for any list of .person rows; `lookup` maps id -> person object.
  function bindPersonClicks(container, lookup) {
    container.addEventListener("click", (e) => {
      const row = e.target.closest(".person");
      if (!row) return;
      const p = lookup.get(row.dataset.id);
      if (p) modal(profileHtml(p));
    });
  }

  document.addEventListener("DOMContentLoaded", layout);
  return { esc, fmt, flag, api, getAccount, setAccount, apiKey, personRow, profileHtml, modal, bindPersonClicks, BRAND };
})();
