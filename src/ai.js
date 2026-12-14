// Claude-powered features:
//   1. aiSearch()      - natural-language search over the PeopleWire database
//   2. publicLookup()  - live web research for PUBLIC, professional info about a person
import Anthropic from "@anthropic-ai/sdk";
import { allPeople, getPerson } from "./store.js";
import { keywordScore, searchPeople, PERSON_TYPES } from "./search.js";
import { fetchCoverage } from "./news.js";
import { socialProfiles, socialMentions } from "./social.js";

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
- "interpretation" is one sentence restating what you searched for.
- Set "needsWeb" to true when the catalog cannot answer the request because it asks about a specific real-world person's (or brand's) news, recent activity, coverage, social posts or anything time-bound ("today", "last 24 hours", "this week", "latest"), or when it names a specific real person who is not in the catalog. Then put that person's or brand's name in "webSubject". Otherwise set "needsWeb" to false and "webSubject" to "".`;

const SEARCH_SCHEMA = {
  type: "object",
  properties: {
    interpretation: { type: "string" },
    needsWeb: { type: "boolean" },
    webSubject: { type: "string" },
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
  required: ["interpretation", "needsWeb", "webSubject", "results"],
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
    return {
      mode: "ai",
      interpretation: parsed.interpretation,
      needsWeb: Boolean(parsed.needsWeb),
      webSubject: parsed.webSubject || "",
      totalResults: people.length,
      people,
    };
  } catch (err) {
    throw wrapApiError(err);
  }
}

// ---------------------------------------------------------------------------
// 2. Public lookup: live web research on a named person
// ---------------------------------------------------------------------------
const LOOKUP_INSTRUCTIONS = `You are a research assistant for a PR & marketing consultancy. Given a person's name (and optional context), use web search to compile a PROFESSIONAL profile that would help a consultant decide whether and how to pitch, partner with, or brief a client about them. The person can be anyone with a professional presence online: a celebrity or executive, but equally a mid-level manager, freelancer or founder whose only footprint is a LinkedIn profile, a company team page, a conference speaker bio or a few quotes in the press.

Scope rules - follow strictly:
- Focus on information relevant to PR and marketing work: job title, employer/outlet, topics or beats they cover, public bios, published articles, podcast episodes, talks, press appearances, and their public professional social accounts or website.
- Never include home addresses, personal phone numbers, personal email addresses, or health details, even if you find them. A work email or press contact published by the person or their organization is fine.
- For public figures, publicly reported personal context (e.g. a widely covered relationship or family business) may appear in the bio when it matters for PR work.
- Search LinkedIn (e.g. "<name> site:linkedin.com/in"), company websites, team pages, conference/speaker pages, podcast guest lists, press releases and news quotes. Search-result snippets of a LinkedIn profile (headline, current role, location) are acceptable sources.
- Several people often share a name. Use the context to pick the right one. If you cannot tell which one is meant, do NOT merge them: list up to 5 distinct people in "candidates" (each with what tells them apart), fill the main fields only for the best match if one is clearly likelier, and explain in "disambiguation".
- If you find no professional footprint at all for this person, set "found" to false and leave the other fields empty.
- For people who are not public figures, stick strictly to their professional life: current and past roles, employer, career history, education as listed professionally, published work, talks, press quotes and professional posts. Leave out their personal social media and personal life entirely.
- Do not guess. If something is not supported by a source, leave it out. Prefer recent sources.

When you are done researching, reply with ONLY a JSON object inside <profile></profile> tags, with exactly these keys:
{
  "found": boolean,
  "isPublicFigure": boolean (true for celebrities, well-known executives, journalists with a public byline, creators etc.; false for people with only a professional footprint),
  "candidates": [{ "name": string, "title": string, "organization": string, "location": string, "url": string }] (only when the name matches several different people; otherwise []),
  "name": string,
  "type": one of ${JSON.stringify(PERSON_TYPES)},
  "title": string,
  "organization": string,
  "location": { "city": string, "country": ISO 3166-1 alpha-2 code or "" },
  "topics": string[] (2-6 lowercase topics they cover, work on or speak about),
  "career": [{ "title": string, "organization": string, "period": string }] (professional history as publicly listed, most recent first; may be empty),
  "bio": string (2-3 sentences, neutral, professional),
  "socials": { "x": string|null, "linkedin": string|null, "instagram": string|null, "tiktok": string|null, "youtube": string|null, "bluesky": string|null, "website": string|null } (exact handles or profile URLs you verified),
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

// Runs a Claude request with the web search tool, resuming paused turns. Returns final text + every source read.
async function runWebResearch({ system, content, maxUses = 6, effort = "medium" }) {
  const messages = [{ role: "user", content }];
  const searchSources = [];
  let response;
  for (let i = 0; i < 5; i++) {
    response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: BETAS,
      fallbacks: "default",
      output_config: { effort },
      system,
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: maxUses }],
      messages,
    });
    searchSources.push(...collectSearchSources(response.content));
    if (response.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: response.content });
  }
  if (response.stop_reason === "refusal") throw new AIError("aiRefused", "The AI declined this request.", 422);
  return { text: textOf(response), searchSources };
}

function mergeSources(...lists) {
  const byUrl = new Map();
  for (const s of lists.flat()) if (s?.url && /^https?:\/\//.test(s.url) && !byUrl.has(s.url)) byUrl.set(s.url, { title: s.title || s.url, url: s.url });
  return [...byUrl.values()];
}

function extractTagged(text, tag) {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  const raw = m ? m[1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw.replace(/^```(?:json)?|```$/gm, "").trim());
}

// ---------------------------------------------------------------------------
// 3. Tip sheet: live, time-bound PR briefing on a public figure or brand
// ---------------------------------------------------------------------------
const TIPSHEET_INSTRUCTIONS = `You are a senior media-monitoring analyst at a PR & marketing consultancy. A consultant gives you a request such as "give me everything on <person or brand> in the last 24 hours". The subject can be a celebrity, a brand, or anyone with a professional presence online, including people whose only footprint is a LinkedIn profile or a company bio. Use web search to build a TIP SHEET: a concise, factual, sourced briefing a PR firm can send to a client or use to plan outreach.

How to research:
- You may be given a COVERAGE LIST: every article that news aggregators (Google News, GDELT) indexed about the subject in the timeframe, numbered [1], [2], ... This is your primary evidence. Read all of it. The tip sheet must reflect the whole list, not just the biggest stories.
- Group EVERY article in the coverage list into storylines (articles about the same event or angle). Each article id goes in exactly one storyline. Put stray or passing mentions in a final storyline called "Other mentions". Order storylines by importance (volume and prominence).
- You may also be given SOCIAL MENTIONS: posts and videos from X, Reddit, YouTube and Bluesky that mention the subject in the timeframe, numbered [s1], [s2], ... Use them for "socialHighlights" (link the post), and let them inform sentiment and storylines. Ignore posts about someone else with the same name.
- Then use web search to verify and enrich the main storylines, and to find what the list cannot show: the subject's own social posts, brand announcements, and anything very recent.
- Some articles in the list may be about a different person who shares the name. Put those in a storyline titled exactly "Not about this person (same name)" and leave them out of the analysis.
- For people with little or no press coverage, look for professional activity instead: LinkedIn posts and job changes (as visible in search results), company news and press releases, conference talks, podcast appearances, articles they wrote, and quotes in the press. If nothing happened in the timeframe, say so in "coverageNote" and give a short professional snapshot (current role, recent professional activity) so the tip sheet is still useful.
- Work out the subject (a person or brand) and the timeframe. If no timeframe is given, use the last 24 hours.
- Search several angles: breaking news, entertainment/business press, the subject's own public social posts as reported, brand deals and launches, legal or regulatory news, upcoming appearances. Run multiple searches with date words (e.g. the month and year) to find the newest items. You have up to 10 searches: use them to cover every angle before writing.
- Only include items you can date inside the timeframe. If you are unsure of a date, say so in the item. If little happened in the timeframe, say that plainly in "coverageNote" and list the most recent items you found, clearly dated.
- Prefer reputable outlets. Mark anything that is rumor or unconfirmed reporting as "unconfirmed" in its summary. Do not speculate.

Scope rules:
- PUBLIC FIGURES (celebrities, well-known executives, politicians, creators, athletes, journalists with a public profile): cover everything that has been publicly reported or that they posted publicly themselves, including their personal life as covered by the press (relationships, public appearances with family, events, controversies, statements).
- PEOPLE WHO ARE NOT PUBLIC FIGURES: cover only their professional life (work, employer, professional posts, talks, press quotes). Leave out their personal social media and personal life entirely.
- For everyone, never include home addresses or exact residence details, personal phone numbers or personal email addresses, details about children beyond what the subject themselves made public, or health information the person has not disclosed publicly.
- If the name matches several different people and the request does not say which one, list them in "candidates" and build the tip sheet on the likeliest match only, explaining this in "coverageNote".

When done, reply with ONLY a JSON object inside <tipsheet></tipsheet> tags with exactly these keys:
{
  "found": boolean (false only if there is no trace of this person or brand at all),
  "isPublicFigure": boolean,
  "candidates": [{ "name": string, "title": string, "organization": string, "location": string, "url": string }] (only when the name is ambiguous; otherwise []),
  "subject": string,
  "subjectType": string (e.g. "celebrity", "executive", "professional", "journalist", "creator", "brand", "politician"),
  "timeframe": string (human-readable, e.g. "Last 24 hours (Dec 12-13, 2026)"),
  "headline": string (the single most important development, one sentence),
  "summary": string[] (3-6 bullet points, most important first),
  "developments": [{ "headline": string, "summary": string (1-2 sentences), "date": "YYYY-MM-DD" or "", "outlet": string, "url": string, "category": one of "news","social","business","entertainment","legal","philanthropy","event","other" }],
  "socialHighlights": [{ "platform": string, "summary": string, "date": "YYYY-MM-DD" or "", "url": string }],
  "brandMentions": [{ "brand": string, "context": string }],
  "sentiment": { "overall": one of "positive","neutral","negative","mixed", "note": string },
  "pitchAngles": string[] (3-5 concrete, timely angles or opportunities for PR/marketing teams),
  "risks": string[] (reputational watch-outs or sensitivities to be aware of; may be empty),
  "upcoming": [{ "date": string, "event": string }],
  "subjectSocials": { "x": string|null, "instagram": string|null, "youtube": string|null, "bluesky": string|null } (the subject's own verified accounts, if they are a public figure or brand; otherwise all null),
  "storylines": [{ "title": string, "summary": string (1-2 sentences), "articleIds": number[] (ids from the coverage list) }] (empty if no coverage list was given),
  "coverageNote": string,
  "sources": [{ "title": string, "url": string }] (only sources you actually relied on for facts in this tip sheet, with outlet and date in the title where known; exclude shop pages, product listings and pages you skimmed but did not use)
}`;

const MAX_LIST_IN_PROMPT = 800;

export async function tipSheet(request, { subject, hours, context = "", publicFigure } = {}) {
  request = String(request ?? "").trim().slice(0, 500);
  if (!request) throw new AIError("parameterMissing", "The 'request' parameter is required.", 400);
  if (!aiEnabled()) throw new AIError("aiNotConfigured", "Tip sheets need ANTHROPIC_API_KEY to be set on the server.", 503);
  const now = new Date();
  try {
    if (!subject) {
      const route = await classifyRequest(request);
      subject = route.subject || request;
      hours = hours || route.hours;
      context = context || route.context || "";
      publicFigure = route.publicFigure;
    }
    hours = Math.min(720, Math.max(1, Number(hours) || 24));

    // 1. Pull every article the aggregators have for this subject and window.
    // Social mentions only for public figures and brands (never personal posts about private people).
    const [coverage, social] = await Promise.all([
      fetchCoverage(subject, hours, context).catch((e) => (console.warn("coverage fetch failed:", e.message), null)),
      publicFigure === false ? null : socialMentions(subject, hours).catch((e) => (console.warn("social fetch failed:", e.message), null)),
    ]);
    const socialText = social?.total
      ? `\n\nSOCIAL MENTIONS: ${social.total} posts (${Object.entries(social.byPlatform).filter(([, n]) => n != null).map(([k, n]) => `${k}: ${n}`).join(", ")}):\n` +
        social.mentions.slice(0, 250).map((m) => `[${m.id}] ${String(m.date || "").slice(0, 16).replace("T", " ")} | ${m.platform} | ${m.author} | ${m.text.replace(/\s+/g, " ")}${m.engagement?.likes != null ? ` | ${m.engagement.likes} likes` : ""}`).join("\n")
      : "";
    const listed = coverage?.articles.slice(0, MAX_LIST_IN_PROMPT) || [];
    const listText = listed.length
      ? `COVERAGE LIST: ${coverage.total} articles from ${coverage.outletCount} outlets in the last ${hours} hours${coverage.total > listed.length ? ` (newest ${listed.length} shown)` : ""}:\n` +
        listed.map((a) => `[${a.id}] ${a.publishedAt ? a.publishedAt.slice(0, 16).replace("T", " ") : "date?"} | ${a.outlet} | ${a.title}`).join("\n")
      : "COVERAGE LIST: unavailable (the news aggregators returned nothing). Rely on web search, and say so in coverageNote.";

    // 2. Claude reads the full list, researches further, and writes the tip sheet.
    const { text, searchSources } = await runWebResearch({
      system: TIPSHEET_INSTRUCTIONS,
      content: `Current date and time (UTC): ${now.toISOString()}\nSubject: ${subject}${context ? ` (${context})` : ""}\nTimeframe: last ${hours} hours\nRequest: ${request}\n\n${listText}${socialText}`,
      maxUses: 10,
    });
    let sheet;
    try {
      sheet = extractTagged(text, "tipsheet");
    } catch {
      throw new AIError("aiError", "The tip sheet could not be assembled. Please try again.", 502);
    }
    for (const k of ["summary", "developments", "socialHighlights", "brandMentions", "pitchAngles", "risks", "upcoming", "storylines", "candidates"]) if (!Array.isArray(sheet[k])) sheet[k] = [];
    if (typeof sheet.found !== "boolean") sheet.found = sheet.isPublicFigure !== false;

    // 3. Attach the complete article list, each tagged with its storyline. Nothing is dropped.
    if (coverage) {
      const byId = new Map(coverage.articles.map((a) => [a.id, { ...a, storyline: null }]));
      const storylines = [];
      for (const st of sheet.storylines) {
        const ids = (st.articleIds || []).filter((id) => byId.has(id) && !byId.get(id).storyline);
        if (!ids.length) continue;
        ids.forEach((id) => (byId.get(id).storyline = st.title));
        storylines.push({ title: st.title, summary: st.summary || "", articleIds: ids });
      }
      const leftover = [...byId.values()].filter((a) => !a.storyline).map((a) => a.id);
      if (leftover.length) {
        const other = storylines.find((x) => /^other/i.test(x.title));
        leftover.forEach((id) => (byId.get(id).storyline = other ? other.title : "Other coverage"));
        if (other) other.articleIds.push(...leftover);
        else storylines.push({ title: "Other coverage", summary: "Articles not grouped into a storyline above.", articleIds: leftover });
      }
      sheet.storylines = storylines;
      sheet.coverage = { ...coverage, articles: [...byId.values()] };
    }

    // Social: every mention found, plus live stats for the subject's own accounts.
    if (social) sheet.social = social;
    if (publicFigure !== false && sheet.subjectSocials) {
      const acc = await socialProfiles(sheet.subjectSocials).catch(() => null);
      if (acc?.accounts.length) sheet.socialAccounts = acc.accounts;
    }

    // Only list sources the tip sheet actually relies on: the ones Claude cited plus any linked items.
    const cited = mergeSources(
      sheet.sources || [],
      sheet.developments.map((d) => ({ title: [d.outlet, d.headline].filter(Boolean).join(": "), url: d.url })),
      sheet.socialHighlights.map((x) => ({ title: `${x.platform}: ${x.summary}`, url: x.url })),
    );
    sheet.sources = (cited.length ? cited : mergeSources(searchSources)).slice(0, 25);
    sheet.subject = sheet.subject || subject;
    sheet.request = request;
    sheet.hours = hours;
    sheet.generatedAt = now.toISOString();
    return sheet;
  } catch (err) {
    throw wrapApiError(err);
  }
}

// ---------------------------------------------------------------------------
// 4. Router: decide whether a request is "find people" or "brief me on someone"
// ---------------------------------------------------------------------------
const ROUTER_SCHEMA = {
  type: "object",
  properties: {
    intent: { type: "string", enum: ["discover", "briefing"] },
    subject: { type: "string" },
    hours: { type: "integer" },
    context: { type: "string" },
    publicFigure: { type: "boolean" },
    interpretation: { type: "string" },
  },
  required: ["intent", "subject", "hours", "context", "publicFigure", "interpretation"],
  additionalProperties: false,
};

export async function classifyRequest(query) {
  const response = await getClient().beta.messages.create({
    model: MODEL,
    max_tokens: 2000,
    betas: BETAS,
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: ROUTER_SCHEMA } },
    system: `You route requests for a PR & marketing people-intelligence tool.
- "discover": the user wants a LIST of people matching a description (e.g. "fintech reporters in New York", "beauty creators with 1M+ followers", "podcasters who interview founders").
- "briefing": the user wants information, news, coverage or activity ABOUT a specific named person or brand (e.g. "everything on Kim Kardashian in the last 24 hours", "what has Elon Musk said this week", "Taylor Swift news").
"subject" is the named person/brand for briefings (just the name, e.g. "Kim Kardashian"), or "" for discover.
"hours" is the requested time window in hours ("last 24 hours"/"today" = 24, "this week" = 168, "last 3 days" = 72, "this month" = 720). Use 24 if no window is given. Use 0 for discover.
"context" is any detail given that identifies which person is meant (company, job title, city, e.g. "Acme Corp" or "marketing director, Chicago"), or "".
"publicFigure" is true if the subject is a brand or a widely known person (celebrity, prominent executive, politician, athlete, creator, journalist with a public profile), false for other people or if unsure.
"interpretation" restates the request in one short sentence.
A briefing can be about anyone, not just famous people (e.g. "everything on Jane Smith from Acme Corp this week").`,
    messages: [{ role: "user", content: query }],
  });
  if (response.stop_reason === "refusal") throw new AIError("aiRefused", "The AI declined this request.", 422);
  return JSON.parse(textOf(response));
}

// ---------------------------------------------------------------------------
// 5. Web discovery: find real people matching a description on the live web
// ---------------------------------------------------------------------------
const DISCOVER_INSTRUCTIONS = `You are a media researcher at a PR & marketing consultancy. Given a description of the kind of people a consultant needs (journalists, editors, creators, influencers, podcasters, executives, analysts, spokespeople...), use web search to find REAL people who match it right now.

How to research:
- Run several searches: outlet staff and author pages, recent bylines on the topic, podcast directories, creator lists, conference speaker lists, LinkedIn-style public bios as reported by the web.
- Prefer people who are currently active (recent articles, episodes or posts). Verify each person's current role from a recent source.
- Respect every constraint in the request (location, beat/topic, platform, audience size, language). If audience size is requested, only include it when a source gives a figure.
- Never invent people, roles or links. Only include someone if a source supports them.

Scope rules: only public, professional information. Never include home addresses, personal phone numbers, personal email addresses or family details. A publicly listed work/press contact is fine.

When done, reply with ONLY a JSON object inside <people></people> tags:
{
  "interpretation": string (one sentence restating what you searched for),
  "people": [{
    "name": string,
    "type": one of ${JSON.stringify(PERSON_TYPES)},
    "title": string,
    "organization": string,
    "location": { "city": string, "country": ISO 3166-1 alpha-2 code or "" },
    "topics": string[] (2-5 lowercase beats/topics),
    "bio": string (1-2 sentences),
    "socials": { "x": string|null, "linkedin": string|null, "instagram": string|null, "tiktok": string|null, "youtube": string|null, "bluesky": string|null, "website": string|null } (exact handles or profile URLs you verified),
    "followers": number|null (only if a source states it),
    "pressContact": string|null,
    "recentActivity": [{ "headline": string, "outlet": string, "date": "YYYY-MM-DD" or "", "url": string }] (1-3 items),
    "whyMatch": string (one sentence a consultant could paste into a media plan),
    "matchScore": integer 0-100,
    "sources": [{ "title": string, "url": string }]
  }] (best match first)
}`;

export async function webDiscover(query, { limit = 10 } = {}) {
  query = String(query ?? "").trim().slice(0, 500);
  if (!query) throw new AIError("parameterMissing", "The 'query' parameter is required.", 400);
  if (!aiEnabled()) throw new AIError("aiNotConfigured", "Live web search needs ANTHROPIC_API_KEY to be set on the server.", 503);
  limit = Math.min(20, Math.max(1, Number(limit) || 10));
  try {
    const { text, searchSources } = await runWebResearch({
      system: DISCOVER_INSTRUCTIONS,
      content: `Today's date: ${new Date().toISOString().slice(0, 10)}\nFind up to ${limit} people for this request: ${query}`,
      maxUses: 8,
    });
    let parsed;
    try {
      parsed = extractTagged(text, "people");
    } catch {
      throw new AIError("aiError", "The search results could not be assembled. Please try again.", 502);
    }
    const now = new Date().toISOString();
    const people = (parsed.people || []).filter((p) => p?.name).slice(0, limit).map((p) => {
      const person = profileToPerson({
        ...p,
        pitchAngles: [],
        confidence: "medium",
        retrievedAt: now,
        sources: mergeSources(p.sources || [], (p.recentActivity || []).map((a) => ({ title: a.headline, url: a.url }))),
      });
      person.audience.followers = Number.isFinite(p.followers) ? p.followers : null;
      person.match = { score: p.matchScore ?? null, reason: p.whyMatch || null };
      return person;
    });
    return { interpretation: parsed.interpretation || query, people, searchedSources: searchSources.length };
  } catch (err) {
    throw wrapApiError(err);
  }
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
    if (!Array.isArray(profile.candidates)) profile.candidates = [];
    if (!Array.isArray(profile.career)) profile.career = [];
    if (typeof profile.found !== "boolean") profile.found = Boolean(profile.name);
    if (profile.found && profile.isPublicFigure !== false && profile.socials) {
      const acc = await socialProfiles(profile.socials).catch(() => null);
      if (acc?.accounts.length) profile.socialAccounts = acc.accounts;
    }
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
    career: profile.career || [],
    isPublicFigure: profile.isPublicFigure !== false,
    sources: profile.sources || [],
    source: "public_web",
    updatedAt: (profile.retrievedAt || new Date().toISOString()).slice(0, 10),
  };
}
