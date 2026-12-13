// Structured filtering + keyword relevance scoring over the people dataset.
import { allPeople } from "./store.js";

export const PERSON_TYPES = ["journalist", "influencer", "creator", "podcaster", "executive", "analyst", "spokesperson"];

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const list = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => norm(x).trim()).filter(Boolean);

function haystack(p) {
  return norm(
    [p.name, p.title, p.organization, p.type, p.topics.join(" "), p.location.city, p.location.country, p.bio, (p.languages || []).join(" "),
      (p.recentActivity || []).map((a) => a.headline).join(" ")].join(" "),
  );
}

export function keywordScore(p, q) {
  const terms = list(String(q ?? "").replace(/\s+/g, ","));
  if (!terms.length) return 0;
  const hay = haystack(p);
  let score = 0;
  for (const t of terms) {
    if (norm(p.name).includes(t)) score += 6;
    if (p.topics.some((x) => norm(x).includes(t))) score += 4;
    if (norm(p.title).includes(t) || norm(p.type).startsWith(t.replace(/s$/, ""))) score += 3;
    if (norm(p.organization).includes(t)) score += 3;
    if (norm(p.location.city).includes(t) || norm(p.location.country) === t) score += 2;
    if (hay.includes(t)) score += 1;
  }
  // Full phrase bonus
  const phrase = norm(q).trim();
  if (phrase.length > 3 && hay.includes(phrase)) score += 5;
  return score;
}

/**
 * Filter + sort. Supported params (all optional):
 * q, type, topics, country, city, organization, language, minFollowers, maxFollowers,
 * minInfluence, source, sortBy (relevancy|influence|followers|recent|name), page, pageSize
 */
export function searchPeople(params = {}, pool = allPeople()) {
  const types = list(params.type);
  const topics = list(params.topics || params.topic);
  const countries = list(params.country);
  const cities = list(params.city);
  const orgs = list(params.organization);
  const langs = list(params.language);
  const minF = Number(params.minFollowers) || 0;
  const maxF = Number(params.maxFollowers) || Infinity;
  const minI = Number(params.minInfluence) || 0;

  let rows = pool.filter((p) => {
    if (types.length && !types.includes(p.type)) return false;
    if (topics.length && !topics.some((t) => p.topics.some((x) => norm(x).includes(t)))) return false;
    if (countries.length && !countries.includes(norm(p.location.country))) return false;
    if (cities.length && !cities.some((c) => norm(p.location.city).includes(c))) return false;
    if (orgs.length && !orgs.some((o) => norm(p.organization).includes(o))) return false;
    if (langs.length && !langs.some((l) => (p.languages || []).some((x) => norm(x) === l))) return false;
    if (params.source && (p.source || "database") !== params.source) return false;
    const f = p.audience?.followers ?? 0;
    if (f < minF || f > maxF) return false;
    if ((p.audience?.influenceScore ?? 0) < minI) return false;
    return true;
  });

  const q = String(params.q ?? "").trim();
  let scored = rows.map((p) => ({ p, s: q ? keywordScore(p, q) : 0 }));
  if (q) scored = scored.filter((x) => x.s > 0);

  const sortBy = params.sortBy || (q ? "relevancy" : "influence");
  const lastActive = (p) => p.recentActivity?.[0]?.date || p.updatedAt || "";
  const sorters = {
    relevancy: (a, b) => b.s - a.s || b.p.audience.influenceScore - a.p.audience.influenceScore,
    influence: (a, b) => (b.p.audience?.influenceScore ?? 0) - (a.p.audience?.influenceScore ?? 0),
    followers: (a, b) => (b.p.audience?.followers ?? 0) - (a.p.audience?.followers ?? 0),
    recent: (a, b) => lastActive(b.p).localeCompare(lastActive(a.p)),
    name: (a, b) => a.p.name.localeCompare(b.p.name),
  };
  scored.sort(sorters[sortBy] || sorters.relevancy);

  const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
  const page = Math.max(1, Number(params.page) || 1);
  return {
    totalResults: scored.length,
    page,
    pageSize,
    people: scored.slice((page - 1) * pageSize, page * pageSize).map((x) => x.p),
  };
}

export function facets() {
  const people = allPeople();
  const count = (fn) => {
    const m = new Map();
    for (const p of people) for (const k of [].concat(fn(p))) m.set(k, (m.get(k) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  };
  return {
    types: count((p) => p.type),
    topics: count((p) => p.topics),
    countries: count((p) => p.location.country),
    organizations: count((p) => p.organization),
  };
}
