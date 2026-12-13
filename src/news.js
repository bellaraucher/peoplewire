// Coverage aggregation: pulls EVERY article indexed by free news aggregators for a subject
// in a time window, then de-duplicates. Sources:
//   - Google News RSS (several regional editions, each returns up to ~100 items)
//   - GDELT DOC 2.0 API (global news monitoring, up to 250 items per query)
// Both are free and need no API key.

const UA = "Mozilla/5.0 (compatible; PeopleWireBot/1.0)";
const GOOGLE_EDITIONS = [
  ["en-US", "US", "US:en"],
  ["en-GB", "GB", "GB:en"],
  ["en-CA", "CA", "CA:en"],
  ["en-AU", "AU", "AU:en"],
  ["en-IN", "IN", "IN:en"],
];

const decode = (s) =>
  String(s ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : "";
};

export function parseGoogleNewsRss(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const outlet = tag(it, "source");
    let title = tag(it, "title");
    if (outlet && title.endsWith(` - ${outlet}`)) title = title.slice(0, -(outlet.length + 3));
    const date = new Date(tag(it, "pubDate"));
    const sourceUrl = (it.match(/<source[^>]*url="([^"]+)"/) || [])[1] || "";
    items.push({
      title,
      outlet: outlet || "",
      outletUrl: sourceUrl,
      url: tag(it, "link"),
      publishedAt: isNaN(date) ? null : date.toISOString(),
      language: "English",
      via: "Google News",
    });
  }
  return items;
}

// GDELT seendate looks like 20261212T143000Z
const gdeltDate = (s) => {
  const m = String(s || "").match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString() : null;
};

export function parseGdelt(json) {
  return (json?.articles || []).map((a) => ({
    title: decode(a.title),
    outlet: a.domain || "",
    outletUrl: a.domain ? `https://${a.domain}` : "",
    url: a.url,
    publishedAt: gdeltDate(a.seendate),
    language: a.language || "",
    country: a.sourcecountry || "",
    via: "GDELT",
  }));
}

async function getText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fromGoogleNews(subject, hours, context = "") {
  const when = hours <= 24 ? "1d" : `${Math.min(30, Math.ceil(hours / 24))}d`;
  const q = encodeURIComponent(`"${subject}"${context ? ` ${context}` : ""} when:${when}`);
  const results = await Promise.allSettled(
    GOOGLE_EDITIONS.map(([hl, gl, ceid]) => getText(`https://news.google.com/rss/search?q=${q}&hl=${hl}&gl=${gl}&ceid=${ceid}`).then(parseGoogleNewsRss)),
  );
  return {
    items: results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    ok: results.some((r) => r.status === "fulfilled"),
  };
}

async function fromGdelt(subject, hours, context = "") {
  const q = encodeURIComponent(`"${subject}"${context ? ` ${context.replace(/[^\p{L}\p{N} ]+/gu, " ").trim()}` : ""}`);
  const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=artlist&maxrecords=250&timespan=${Math.max(1, Math.round(hours))}h&format=json&sort=datedesc`;
  try {
    const text = await getText(url);
    return { items: parseGdelt(JSON.parse(text)), ok: true };
  } catch {
    return { items: [], ok: false }; // GDELT returns plain-text errors and is sometimes rate limited
  }
}

const normTitle = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function dedupeAndFilter(items, { hours, now = new Date() }) {
  const cutoff = now.getTime() - hours * 3600_000;
  const seenUrl = new Set();
  const seenTitle = new Map();
  const out = [];
  for (const a of items) {
    if (!a.title || !a.url) continue;
    const t = a.publishedAt ? Date.parse(a.publishedAt) : NaN;
    if (!Number.isNaN(t) && (t < cutoff || t > now.getTime() + 3600_000)) continue; // outside the window
    const nt = normTitle(a.title);
    if (seenUrl.has(a.url)) continue;
    const dup = seenTitle.get(nt);
    if (dup) { // same headline from another feed: keep one, remember the extra feed
      if (!dup.via.includes(a.via)) dup.via += ` + ${a.via}`;
      continue;
    }
    seenUrl.add(a.url);
    const rec = { ...a };
    seenTitle.set(nt, rec);
    out.push(rec);
  }
  out.sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")));
  return out.map((a, i) => ({ id: i + 1, ...a }));
}

/** Every article the aggregators know about for `subject` in the last `hours` hours. */
export async function fetchCoverage(subject, hours = 24, context = "") {
  hours = Math.min(24 * 30, Math.max(1, Number(hours) || 24));
  // With context (e.g. a company), search "name + context" first to avoid namesakes;
  // if that finds nothing, fall back to the name alone and let Claude set aside namesakes.
  let [g, d] = await Promise.all([fromGoogleNews(subject, hours, context), fromGdelt(subject, hours, context)]);
  let articles = dedupeAndFilter([...g.items, ...d.items], { hours });
  if (context && !articles.length) {
    [g, d] = await Promise.all([fromGoogleNews(subject, hours), fromGdelt(subject, hours)]);
    articles = dedupeAndFilter([...g.items, ...d.items], { hours });
  }
  const outlets = new Map();
  for (const a of articles) outlets.set(a.outlet, (outlets.get(a.outlet) || 0) + 1);
  return {
    subject,
    hours,
    total: articles.length,
    outletCount: outlets.size,
    topOutlets: [...outlets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
    feeds: { googleNews: g.ok, gdelt: d.ok },
    articles,
  };
}
