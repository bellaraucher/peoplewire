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
    ask: (query, limit = 10) => request(`/v1/ask`, { method: "POST", key: apiKey(), body: { query, limit } }),
    tipsheet: (req) => request(`/v1/tipsheet`, { method: "POST", key: apiKey(), body: { request: req } }),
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
          ? `${acct.isAdmin ? `<a class="btn btn-ghost btn-sm" href="/admin">Admin</a>` : ""}<a class="btn btn-ghost btn-sm" href="/account">Account</a><button class="btn btn-ghost btn-sm" id="logout">Log out</button>`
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
        <h4>${esc(p.name)} <span class="badge b-${esc(p.type)}">${esc(p.type)}</span>${p.source === "public_web" ? ` <span class="badge b-public">real · web</span>` : ` <span class="badge b-analyst" title="Fictional sample profile">sample</span>`}</h4>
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
      ${candidatesHtml(p.candidates)}
      <p>${esc(p.bio)}</p>
      ${!publicProfile && a.followers != null ? `<div class="kv"><div><b>${fmt(a.followers)}</b><span>Followers</span></div><div><b>${a.engagementRate ?? "—"}%</b><span>Engagement</span></div><div><b>${a.influenceScore ?? "—"}</b><span>Influence score</span></div></div>` : ""}
      ${publicProfile && p.confidence ? `<div class="small muted">Confidence: <b>${esc(p.confidence)}</b></div>` : ""}
      <div class="profile-section"><h4>Topics</h4><div class="tags">${(p.topics || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div></div>
      <div class="profile-section"><h4>Channels</h4>${socialLinks(p.socials) || '<span class="muted small">None listed</span>'}
        ${p.contact?.email ? `<div class="small" style="margin-top:8px">Email: <code>${esc(p.contact.email)}</code> · Prefers: ${esc(p.contact.preferredChannel || "—")}</div>` : ""}
        ${p.pressContact || p.contact?.pressContact ? `<div class="small" style="margin-top:8px">Press contact: ${esc(p.pressContact || p.contact.pressContact)}</div>` : ""}</div>
      ${socialAccountsHtml(p.socialAccounts)}
      ${(p.career || []).length ? `<div class="profile-section"><h4>Career</h4><ul>${p.career.map((c) => `<li><b>${esc(c.title)}</b>${c.organization ? `, ${esc(c.organization)}` : ""} <span class="muted small">${esc(c.period || "")}</span></li>`).join("")}</ul></div>` : ""}
      ${pitch ? `<div class="profile-section"><h4>${publicProfile || p.source === "public_web" ? "Pitch angles" : "Pitch preferences"}</h4><ul>${pitch}</ul></div>` : ""}
      ${activity ? `<div class="profile-section"><h4>Recent activity</h4><ul>${activity}</ul></div>` : ""}
      ${sources ? `<div class="profile-section"><h4>Sources</h4><ul class="small">${sources}</ul></div>` : ""}
      <div class="small muted" style="margin-top:18px">ID: <code>${esc(p.id || "not saved")}</code>${p.updatedAt ? ` · Updated ${esc(p.updatedAt)}` : ""}</div>`;
  }

  // ---- Social ----
  const ICON = { YouTube: "▶️", X: "𝕏", Instagram: "📸", Bluesky: "🦋", Reddit: "👽" };
  const eng = (e = {}) => [e.views != null && `${fmt(e.views)} views`, e.likes != null && `${fmt(e.likes)} likes`, e.reposts != null && `${fmt(e.reposts)} reposts`, e.comments != null && `${fmt(e.comments)} comments`].filter(Boolean).join(" · ");
  function socialAccountsHtml(accounts) {
    if (!accounts?.length) return "";
    return `<div class="profile-section"><h4>Live social stats</h4><div class="social-grid">${accounts.map((a) => {
      const u = safeUrl(a.url);
      return `<div class="social-card">
        <div><b>${ICON[a.platform] || ""} ${esc(a.platform)}</b> ${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="small">${esc(a.handle || "")}</a>` : esc(a.handle || "")}</div>
        <div class="social-nums"><span><b>${fmt(a.followers)}</b> followers</span>${a.posts != null ? `<span><b>${fmt(a.posts)}</b> posts</span>` : ""}${a.totalViews != null ? `<span><b>${fmt(a.totalViews)}</b> views</span>` : ""}</div>
        ${(a.recent || []).slice(0, 3).map((r) => { const ru = safeUrl(r.url); return `<div class="small" style="margin-top:6px">${ru ? `<a href="${esc(ru)}" target="_blank" rel="noopener noreferrer">${esc(r.text || "(post)")}</a>` : esc(r.text)}<br><span class="muted">${r.date ? esc(new Date(r.date).toLocaleDateString()) : ""} ${esc(eng(r))}</span></div>`; }).join("")}
      </div>`;
    }).join("")}</div></div>`;
  }
  function socialMentionsHtml(social) {
    if (!social) return "";
    const counts = Object.entries(social.byPlatform || {}).map(([k, n]) => `${ICON[k] || ""} ${esc(k)}: <b>${n == null ? "unavailable" : n}</b>`).join(" &nbsp; ");
    if (!social.total) return `<div class="profile-section"><h4>Social mentions</h4><p class="small muted">${counts || "No social platforms connected yet."}</p></div>`;
    const groups = {};
    for (const m of social.mentions) (groups[m.platform] ||= []).push(m);
    return `<div class="profile-section"><h4>Social mentions: ${social.total} posts</h4><p class="small muted">${counts}</p>
      ${Object.entries(groups).map(([pl, items]) => `<details class="story"><summary><b>${ICON[pl] || ""} ${esc(pl)}</b> <span class="tag">${items.length}</span></summary><ol class="small">${items.map((m) => {
        const u = safeUrl(m.url);
        return `<li>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(m.text || "(post)")}</a>` : esc(m.text)} <span class="muted">· ${esc(m.author || "")}${m.date ? " · " + esc(new Date(m.date).toLocaleString()) : ""}${eng(m.engagement) ? " · " + esc(eng(m.engagement)) : ""}</span></li>`;
      }).join("")}</ol></details>`).join("")}</div>`;
  }

  // People who share a name: each gets a "this one" button (data-name / data-context).
  function candidatesHtml(list, label = "Research this one") {
    if (!list?.length) return "";
    return `<div class="alert alert-info"><b>Several people share this name.</b> Pick the one you mean:
      <ul style="margin:8px 0 0;padding-left:18px">${list.map((c) => {
        const ctx = [c.title, c.organization, c.location].filter(Boolean).join(", ");
        const u = safeUrl(c.url);
        return `<li style="margin-bottom:6px"><b>${esc(c.name)}</b>: ${esc(ctx)} ${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" class="small">source</a>` : ""}
          <button class="btn btn-ghost btn-sm pick-candidate" data-name="${esc(c.name)}" data-context="${esc([c.title, c.organization].filter(Boolean).join(", "))}">${label}</button></li>`;
      }).join("")}</ul></div>`;
  }

  // ---- Tip sheets ----
  const CAT = { news: "📰", social: "💬", business: "💼", entertainment: "🎬", legal: "⚖️", philanthropy: "🤝", event: "📅", other: "•" };
  function tipSheetHtml(t) {
    const link = (url, text) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text); };
    const list = (items) => items.map((x) => `<li>${esc(x)}</li>`).join("");
    const sentimentColor = { positive: "b-executive", negative: "b-influencer", mixed: "b-spokesperson", neutral: "b-analyst" }[t.sentiment?.overall] || "b-analyst";
    return `<div class="tipsheet">
      <div class="small muted">TIP SHEET · ${esc(t.timeframe || "")}</div>
      <h2 style="margin:6px 0 4px">${esc(t.subject)}</h2>
      <div class="small muted">${esc(t.subjectType || "")} · Generated ${esc(new Date(t.generatedAt).toLocaleString())}</div>
      ${candidatesHtml(t.candidates, "Use this person")}
      ${t.coverage ? `<div class="kv" style="margin-top:14px"><div><b>${t.coverage.total.toLocaleString()}</b><span>Articles in window</span></div><div><b>${t.coverage.outletCount}</b><span>Outlets</span></div><div><b>${t.storylines?.length || 0}</b><span>Storylines</span></div></div>` : ""}
      ${t.headline ? `<div class="alert alert-info" style="margin-top:14px"><b>Top line:</b> ${esc(t.headline)}</div>` : ""}
      ${t.coverageNote ? `<div class="small muted" style="margin-bottom:10px">${esc(t.coverageNote)}</div>` : ""}
      ${t.summary.length ? `<div class="profile-section"><h4>Summary</h4><ul>${list(t.summary)}</ul></div>` : ""}
      ${t.developments.length ? `<div class="profile-section"><h4>Key developments</h4><ul>${t.developments.map((d) => `<li style="margin-bottom:10px">${CAT[d.category] || "•"} <b>${link(d.url, d.headline)}</b><br><span class="small">${esc(d.summary)}</span><br><span class="small muted">${esc(d.outlet || "")}${d.date ? " · " + esc(d.date) : ""}</span></li>`).join("")}</ul></div>` : ""}
      ${t.socialHighlights.length ? `<div class="profile-section"><h4>Social highlights</h4><ul>${t.socialHighlights.map((x) => `<li><b>${esc(x.platform)}</b>: ${link(x.url, x.summary)} <span class="small muted">${esc(x.date || "")}</span></li>`).join("")}</ul></div>` : ""}
      ${t.brandMentions.length ? `<div class="profile-section"><h4>Brand mentions</h4><ul>${t.brandMentions.map((b) => `<li><b>${esc(b.brand)}</b>: ${esc(b.context)}</li>`).join("")}</ul></div>` : ""}
      ${t.sentiment?.overall ? `<div class="profile-section"><h4>Sentiment</h4><span class="badge ${sentimentColor}">${esc(t.sentiment.overall)}</span> <span class="small">${esc(t.sentiment.note || "")}</span></div>` : ""}
      ${t.pitchAngles.length ? `<div class="profile-section"><h4>PR angles & opportunities</h4><ul>${list(t.pitchAngles)}</ul></div>` : ""}
      ${t.risks.length ? `<div class="profile-section"><h4>Watch-outs</h4><ul>${list(t.risks)}</ul></div>` : ""}
      ${t.upcoming.length ? `<div class="profile-section"><h4>Upcoming</h4><ul>${t.upcoming.map((u) => `<li><b>${esc(u.date)}</b>: ${esc(u.event)}</li>`).join("")}</ul></div>` : ""}
      ${socialAccountsHtml(t.socialAccounts)}
      ${socialMentionsHtml(t.social)}
      ${coverageHtml(t, link)}
      ${t.sources?.length ? `<div class="profile-section"><h4>Key sources (${t.sources.length})</h4><ol class="small">${t.sources.map((x) => `<li>${link(x.url, x.title || x.url)}</li>`).join("")}</ol></div>` : ""}
    </div>`;
  }
  function coverageHtml(t, link) {
    if (!t.coverage) return "";
    if (!t.coverage.total) return `<div class="profile-section"><h4>Full coverage</h4><p class="small muted">The news aggregators returned no articles for this window, so this tip sheet is based on web search only.</p></div>`;
    const byId = new Map(t.coverage.articles.map((a) => [a.id, a]));
    const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
    const groups = (t.storylines || []).map((st) => {
      const arts = st.articleIds.map((id) => byId.get(id)).filter(Boolean);
      return `<details class="story"><summary><b>${esc(st.title)}</b> <span class="tag">${arts.length} article${arts.length === 1 ? "" : "s"}</span><div class="small muted">${esc(st.summary)}</div></summary>
        <ol class="small">${arts.map((a) => `<li>${link(a.url, a.title)} <span class="muted">· ${esc(a.outlet)}${a.publishedAt ? " · " + esc(when(a.publishedAt)) : ""}</span></li>`).join("")}</ol></details>`;
    }).join("");
    const top = (t.coverage.topOutlets || []).map((o) => `${esc(o.name)} (${o.count})`).join(", ");
    return `<div class="profile-section"><h4>Full coverage: ${t.coverage.total.toLocaleString()} articles from ${t.coverage.outletCount} outlets</h4>
      <p class="small muted">Every article Google News and GDELT indexed for "${esc(t.coverage.subject)}" in the last ${t.coverage.hours} hours, grouped by storyline. Click a storyline to see all its articles.${top ? ` Most active outlets: ${top}.` : ""}</p>
      ${groups}</div>`;
  }

  function coverageCsv(t) {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["#", "Published (UTC)", "Outlet", "Headline", "Storyline", "Language", "Country", "Found via", "URL"]];
    for (const a of t.coverage?.articles || []) rows.push([a.id, a.publishedAt || "", a.outlet, a.title, a.storyline || "", a.language || "", a.country || "", a.via || "", a.url]);
    for (const m of t.social?.mentions || []) rows.push([m.id, m.date || "", `${m.platform} ${m.author || ""}`.trim(), m.text, "Social mention", "", "", m.platform, m.url]);
    return "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n");
  }

  function tipSheetText(t) {
    const L = [];
    L.push(`TIP SHEET: ${t.subject}`, `${t.timeframe || ""}`, `Generated ${new Date(t.generatedAt).toLocaleString()}`, "");
    if (t.headline) L.push(`TOP LINE: ${t.headline}`, "");
    if (t.coverageNote) L.push(t.coverageNote, "");
    const sec = (title, rows) => { if (rows.length) L.push(title.toUpperCase(), ...rows, ""); };
    sec("Summary", t.summary.map((x) => `- ${x}`));
    sec("Key developments", t.developments.map((d) => `- ${d.headline} (${[d.outlet, d.date].filter(Boolean).join(", ")})\n  ${d.summary}${d.url ? `\n  ${d.url}` : ""}`));
    sec("Social highlights", t.socialHighlights.map((x) => `- ${x.platform}: ${x.summary}${x.url ? ` (${x.url})` : ""}`));
    sec("Brand mentions", t.brandMentions.map((b) => `- ${b.brand}: ${b.context}`));
    if (t.sentiment?.overall) L.push(`SENTIMENT: ${t.sentiment.overall}. ${t.sentiment.note || ""}`, "");
    sec("PR angles & opportunities", t.pitchAngles.map((x) => `- ${x}`));
    sec("Watch-outs", t.risks.map((x) => `- ${x}`));
    sec("Upcoming", t.upcoming.map((u) => `- ${u.date}: ${u.event}`));
    sec("Key sources", (t.sources || []).map((x, i) => `${i + 1}. ${x.title} ${x.url}`));
    if (t.social?.total) {
      L.push(`SOCIAL MENTIONS: ${t.social.total} posts`, "");
      for (const m of t.social.mentions) L.push(`- [${m.platform}] ${m.author || ""}: ${m.text} (${String(m.date || "").slice(0, 16).replace("T", " ")}) ${m.url}`);
      L.push("");
    }
    if (t.coverage?.total) {
      const byId = new Map(t.coverage.articles.map((a) => [a.id, a]));
      L.push(`FULL COVERAGE: ${t.coverage.total} articles from ${t.coverage.outletCount} outlets (last ${t.coverage.hours} hours)`, "");
      for (const st of t.storylines || []) {
        L.push(`${st.title} (${st.articleIds.length})`);
        for (const id of st.articleIds) { const a = byId.get(id); if (a) L.push(`- ${a.title} (${a.outlet}${a.publishedAt ? ", " + a.publishedAt.slice(0, 16).replace("T", " ") + " UTC" : ""}) ${a.url}`); }
        L.push("");
      }
    }
    return L.join("\n");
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
  return { candidatesHtml, coverageCsv, tipSheetHtml, tipSheetText, esc, fmt, flag, api, getAccount, setAccount, apiKey, personRow, profileHtml, modal, bindPersonClicks, BRAND };
})();
