// Claude-powered features:
//   1. aiSearch()      - natural-language search over the PeopleWire database
//   2. publicLookup()  - live web research for PUBLIC, professional info about a person
import Anthropic from "@anthropic-ai/sdk";
import { allPeople, getPerson } from "./store.js";
import { keywordScore, searchPeople, PERSON_TYPES } from "./search.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const BETAS = ["server-side-fallback-2026-07-01"]; // re-route automatically if a request is declined

let client = null;
export const aiEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

export class AIError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function wrapApiError(err) {
  if (err instanceof AIError) return err;
  if (err instanceof Anthropic.RateLimitError) return new AIError("aiRateLimited", "The AI service is busy. Please retry in a moment.", 429);
  if (err instanceof Anthropic.AuthenticationError) return new AIError("aiNotConfigured", "The server's Anthropic credentials are invalid.", 503);
  if (err instanceof Anthropic.APIConnectionError) return new AIError("aiUnavailable", "Could not reach the AI service.", 503);
  if (err instanceof Anthropic.APIError) return new AIError("aiError", `AI service error: ${err.message}`, 502);
  return new AIError("aiError", err?.message || "Unknown AI error", 500);
}

const textOf = (msg) => msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");

// ---------------------------------------------------------------------------
// 1. AI search over the database
// ---------------------------------------------------------------------------
const SEARCH_INSTRUCTIONS = `You are the search engine behind PeopleWire, a people-intelligence database used by PR and marketing consultants to find journalists, creators, influencers, podcasters, executives, analysts and spokespeople.

You receive a user's natural-language request and a catalog of people (one per line, pipe-separated):
id | name | type | title | organization | city, country | topics | followers | influence score (0-100) | languages

Return the people from the catalog who best match the request, best match first.
- Interpret intent like a PR professional would: "reporters who'd cover a fintech launch" means journalists (and possibly podcasters) whose topics include fintech, startups, personal finance or venture capital.
- Respect hard constraints (location, type, audience size, language) strictly. Treat "big"/"top" as high followers or influence.
- If a name is given, return that person (and close name matches) first.
- Only use ids that appear in the catalog. Never invent people.
- Return at most the requested number of results; return fewer (or none) if few people genuinely fit.
- "reason" is one short sentence a consultant could paste into a pitch plan, explaining why this person fits.
- "score" is 0-100 match quality.
- "interpretation" is one sentence restating what you searched for.`;

const SEARCH_SCHEMA = {
  type: "object",
  properties: {
    interpretation: { type: "string" },
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          score: { type: "integer" },
          reason: { type: "string" },
        },
        required: ["id", "score", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["interpretation", "results"],
  additionalProperties: false,
};

const catalogLine = (p) =>
  [p.id, p.name, p.type, p.title, p.organization, `${p.location.city}, ${p.location.country}`, p.topics.join("; "),
    p.audience?.followers ?? 0, p.audience?.influenceScore ?? 0, (p.languages || []).join("; ")].join(" | ");

const MAX_CATALOG = Number(process.env.AI_MAX_CATALOG || 600);

function buildCatalog(query) {
  let pool = allPeople();
  if (pool.length > MAX_CATALOG) {
    // Large datasets: pre-rank by keyword overlap so the most plausible candidates reach the model.
    pool = pool
      .map((p) => ({ p, s: keywordScore(p, query) + (p.audience?.influenceScore ?? 0) / 100 }))
      .sort((a, b) => b.s - a.s)
      .slice(0, MAX_CATALOG)
      .map((x) => x.p);
  }
  return pool.map(catalogLine).join("\n");
}

export async function aiSearch(query, { limit = 12 } = {}) {
  query = String(query ?? "").trim().slice(0, 500);
  if (!query) throw new AIError("parameterMissing", "The 'query' parameter is required.", 400);
  limit = Math.min(50, Math.max(1, Number(limit) || 12));

  // Graceful degradation: keyword search when no Anthropic credentials are configured.
  if (!aiEnabled()) {
    const r = searchPeople({ q: query, pageSize: limit });
    return {
      mode: "keyword",
      interpretation: `Keyword search for "${query}" (AI search is not configured on this server).`,
      totalResults: r.people.length,
      people: r.people.map((p) => ({ ...p, match: { score: null, reason: null } })),
    };
  }

  try {
    const response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: BETAS,
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SEARCH_SCHEMA } },
      system: [
        { type: "text", text: SEARCH_INSTRUCTIONS },
        // Catalog is stable between requests, so cache it.
        { type: "text", text: `CATALOG:\n${buildCatalog(query)}`, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: `Request: ${query}\nReturn up to ${limit} results.` }],
    });

    if (response.stop_reason === "refusal") throw new AIError("aiRefused", "The AI declined this search request.", 422);
    if (response.stop_reason === "max_tokens") throw new AIError("aiError", "The AI response was cut off. Try a narrower query.", 502);

    const parsed = JSON.parse(textOf(response));
    const seen = new Set();
    const people = [];
    for (const r of parsed.results || []) {
      const p = getPerson(r.id);
      if (!p || seen.has(p.id)) continue; // drop anything not actually in the database
      seen.add(p.id);
      people.push({ ...p, match: { score: r.score, reason: r.reason } });
      if (people.length >= limit) break;
    }
    return { mode: "ai", interpretation: parsed.interpretation, totalResults: people.length, people };
  } catch (err) {
    throw wrapApiError(err);
  }
}

// ---------------------------------------------------------------------------
// 2. Public lookup: live web research on a named person
// ---------------------------------------------------------------------------
const LOOKUP_INSTRUCTIONS = `You are a research assistant for a PR & marketing consultancy. Given a person's name (and optional context), use web search to compile a PUBLIC, PROFESSIONAL profile that would help a consultant decide whether and how to pitch or partner with them.

Scope rules - follow strictly:
- Only include information the person has made public in a professional capacity: job title, employer/outlet, topics or beats they cover, public bios, published articles, podcast episodes, talks, press appearances, and their public professional social accounts or website.
- Never include home addresses, personal phone numbers, personal email addresses, family members, health, finances, or other private details, even if you find them. A work email or press contact published by the person or their organization is fine.
- If the name is ambiguous, pick the most prominent public professional match consistent with the context, and explain the ambiguity in "disambiguation".
- If the person does not appear to have a public professional presence (a private individual), set "isPublicFigure" to false, leave the other fields empty, and explain briefly in "disambiguation". Do not profile private individuals.
- Do not guess. If something is not supported by a source, leave it out. Prefer recent sources.

When you are done researching, reply with ONLY a JSON object inside <profile></profile> tags, with exactly these keys:
{
  "isPublicFigure": boolean,
  "name": string,
  "type": one of ${JSON.stringify(PERSON_TYPES)},
  "title": string,
  "organization": string,
  "location": { "city": string, "country": ISO 3166-1 alpha-2 code or "" },
  "topics": string[] (3-6 lowercase topics they publicly cover or speak about),
  "bio": string (2-3 sentences, neutral, professional),
  "socials": { "x": string|null, "linkedin": string|null, "instagram": string|null, "tiktok": string|null, "youtube": string|null, "website": string|null },
  "pressContact": string|null (only a publicly listed professional contact route),
  "recentActivity": [{ "headline": string, "outlet": string, "date": "YYYY-MM-DD" or "", "url": string }] (up to 5, most recent first),
  "pitchAngles": string[] (2-4 concrete ideas for how a PR/marketing team could approach them, based on what they cover),
  "confidence": "high" | "medium" | "low",
  "disambiguation": string,
  "sources": [{ "title": string, "url": string }]
}`;

function extractJsonProfile(text) {
  const tagged = text.match(/<profile>([\s\S]*?)<\/profile>/);
  const raw = tagged ? tagged[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw.replace(/^```(?:json)?|```$/gm, "").trim());
}

function collectSearchSources(content) {
  const out = [];
  for (const b of content) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) if (r.type === "web_search_result") out.push({ title: r.title, url: r.url });
    }
  }
  return out;
}

const slugify = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

export async function publicLookup(name, context = "") {
  name = String(name ?? "").trim().slice(0, 120);
  context = String(context ?? "").trim().slice(0, 300);
  if (!name) throw new AIError("parameterMissing", "The 'name' parameter is required.", 400);
  if (!aiEnabled()) throw new AIError("aiNotConfigured", "Public lookup needs ANTHROPIC_API_KEY to be set on the server.", 503);

  const messages = [{ role: "user", content: `Person: ${name}${context ? `\nContext: ${context}` : ""}` }];
  const searchSources = [];

  try {
    let response;
    // Server tools can pause long turns (stop_reason "pause_turn"); resume up to a few times.
    for (let i = 0; i < 4; i++) {
      response = await getClient().beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: BETAS,
        fallbacks: "default",
        output_config: { effort: "medium" },
        system: LOOKUP_INSTRUCTIONS,
        tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6 }],
        messages,
      });
      searchSources.push(...collectSearchSources(response.content));
      if (response.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: response.content });
    }

    if (response.stop_reason === "refusal") throw new AIError("aiRefused", "The AI declined to research this person.", 422);

    let profile;
    try {
      profile = extractJsonProfile(textOf(response));
    } catch {
      throw new AIError("aiError", "The AI response could not be parsed. Please try again.", 502);
    }

    // Merge sources the model cited with the search results it actually read.
    const byUrl = new Map();
    for (const s of [...(profile.sources || []), ...searchSources]) if (s?.url && !byUrl.has(s.url)) byUrl.set(s.url, s);
    profile.sources = [...byUrl.values()].slice(0, 12);
    if (!PERSON_TYPES.includes(profile.type)) profile.type = "spokesperson";
    profile.slug = slugify(profile.name || name);
    profile.retrievedAt = new Date().toISOString();
    return profile;
  } catch (err) {
    throw wrapApiError(err);
  }
}

// Convert a lookup profile into the standard person record so it can be stored & searched.
export function profileToPerson(profile) {
  return {
    id: null,
    name: profile.name,
    slug: profile.slug || slugify(profile.name),
    type: PERSON_TYPES.includes(profile.type) ? profile.type : "spokesperson",
    title: profile.title || "",
    organization: profile.organization || "",
    topics: (profile.topics || []).map((t) => String(t).toLowerCase()).slice(0, 8),
    location: { city: profile.location?.city || "", country: (profile.location?.country || "").toUpperCase() },
    languages: profile.languages || [],
    bio: profile.bio || "",
    socials: profile.socials || {},
    audience: { followers: null, engagementRate: null, influenceScore: profile.confidence === "high" ? 70 : 50 },
    contact: { email: null, preferredChannel: profile.pressContact ? "press contact" : null, pressContact: profile.pressContact || null, pitchPreferences: profile.pitchAngles || [] },
    recentActivity: profile.recentActivity || [],
    sources: profile.sources || [],
    source: "public_web",
    updatedAt: (profile.retrievedAt || new Date().toISOString()).slice(0, 10),
  };
}
