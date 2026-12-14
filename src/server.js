import express from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

try { process.loadEnvFile(); } catch { /* no .env file - fine */ }

const { allPeople, getPerson, savePublicPerson, findUserByEmail, findUserByKey, addUser, saveUsers, addLead, saveLeads, allUsers, allLeads, initStore, flushDb, storageMode, isRemoved, removePerson, removedPeople } = await import("./store.js");
const { emailEnabled, sendEmail, notifyOwner } = await import("./email.js");
await initStore();
const { searchPeople, facets, PERSON_TYPES } = await import("./search.js");
const { connectors } = await import("./social.js");
const { aiSearch, publicLookup, tipSheet, webDiscover, classifyRequest, profileToPerson, aiEnabled, AIError } = await import("./ai.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
// Stripe webhooks must see the raw body to verify the signature, so this route
// is registered before the JSON parser.
app.post("/api/stripe/webhook", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => stripeWebhook(req, res));
app.use(express.json({ limit: "200kb" }));

// ---- Plans & limits ---------------------------------------------------------
export const PLANS = {
  developer: { name: "Developer", price: 0, daily: 100, aiDaily: 25, lookupDaily: 25 },
  // Each live web search / tip sheet costs roughly $0.40-$1.50 in Claude usage,
  // so keep lookupDaily low enough that a busy customer can't cost more than they pay.
  business: { name: "Business", price: 399, daily: 5000, aiDaily: 200, lookupDaily: 20 },
  enterprise: { name: "Enterprise", price: null, daily: 1_000_000, aiDaily: 50000, lookupDaily: 5000 },
};

const today = () => new Date().toISOString().slice(0, 10);
const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---- Helpers ----------------------------------------------------------------
const fail = (res, status, code, message) => res.status(status).json({ status: "error", code, message });

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString("hex") };
}
const newApiKey = () => "pw_" + crypto.randomBytes(20).toString("hex");

function publicUser(u) {
  const plan = PLANS[u.plan] || PLANS.developer;
  const usage = u.usage?.date === today() ? u.usage : { date: today(), requests: 0, ai: 0, lookups: 0 };
  return { name: u.name, email: u.email, company: u.company, plan: u.plan, planName: plan.name, apiKey: u.apiKey, createdAt: u.createdAt, usage, limits: plan, isAdmin: u.role === "admin", billing: u.stripe ? { status: u.stripe.status, canManage: Boolean(u.stripe.customerId) } : null };
}

// ---- Owner (admin) account ----------------------------------------------------
// ADMIN_EMAIL + ADMIN_PASSWORD (+ optional ADMIN_API_KEY) in the host's
// environment variables recreate the owner account on every start, so the
// owner can always log in and keeps the same API key even without a database.
function ensureOwner() {
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "";
  if (!email || !password) return;
  const fixedKey = (process.env.ADMIN_API_KEY || "").trim();
  if (fixedKey && fixedKey.length < 24) console.warn("  ADMIN_API_KEY ignored: use at least 24 characters.");
  let user = findUserByEmail(email);
  if (!user) {
    user = addUser({ name: "Owner", email, company: "PeopleWire", apiKey: newApiKey(), createdAt: new Date().toISOString(), usage: { date: today(), requests: 0, ai: 0, lookups: 0 } });
  }
  Object.assign(user, hashPassword(password), { role: "admin", plan: "enterprise", disabled: false });
  if (fixedKey.length >= 24) {
    const other = findUserByKey(fixedKey);
    if (other && other !== user) other.apiKey = newApiKey();
    user.apiKey = fixedKey;
  }
  saveUsers();
  console.log(`  Owner account ready: ${email}`);
}
ensureOwner();

// Remember what each key is used for, so the owner can see it on /admin.
function recordActivity(req, user) {
  const b = req.body && typeof req.body === "object" ? req.body : {};
  const q = req.query || {};
  const text = [q.query, q.q, q.name, b.query, b.q, b.name, b.request].find((v) => typeof v === "string" && v.trim()) || "";
  user.lastActiveAt = new Date().toISOString();
  user.totals = user.totals || { requests: 0, ai: 0, lookups: 0 };
  user.totals.requests++;
  user.activity = [{ at: user.lastActiveAt, endpoint: `${req.method} ${req.baseUrl}${req.path}`, query: text.slice(0, 200) }, ...(user.activity || [])].slice(0, 100);
}

// Simple in-memory IP limiter for unauthenticated demo endpoints.
const ipHits = new Map();
function ipLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + req.path;
    const now = Date.now();
    const hits = (ipHits.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= max) return fail(res, 429, "rateLimited", "Demo limit reached. Create a free API key for higher limits.");
    hits.push(now);
    ipHits.set(key, hits);
    next();
  };
}

// API-key auth + metering. `kind` is "requests" | "ai" | "lookups".
function requireKey(kind = "requests") {
  return (req, res, next) => {
    const key = req.get("X-Api-Key") || req.query.apiKey || (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!key) return fail(res, 401, "apiKeyMissing", "Your API key is missing. Append it to the URL with ?apiKey=, or use the X-Api-Key header.");
    const user = findUserByKey(key);
    if (!user) return fail(res, 401, "apiKeyInvalid", "Your API key hasn't been entered correctly. Double check it and try again.");
    if (user.disabled) return fail(res, 401, "apiKeyDisabled", "Your API key has been disabled.");

    const plan = PLANS[user.plan] || PLANS.developer;
    if (user.usage?.date !== today()) user.usage = { date: today(), requests: 0, ai: 0, lookups: 0 };
    const limit = { requests: plan.daily, ai: plan.aiDaily, lookups: plan.lookupDaily }[kind];
    if (user.usage.requests >= plan.daily || (kind !== "requests" && user.usage[kind] >= limit)) {
      return fail(res, 429, "rateLimited", `You have exceeded your ${plan.name} plan's daily ${kind === "requests" ? "request" : kind === "ai" ? "AI search" : "live web search"} limit. Upgrade for more.`);
    }
    user.usage.requests++;
    if (kind !== "requests") user.usage[kind]++;
    recordActivity(req, user);
    if (kind !== "requests") user.totals[kind] = (user.totals[kind] || 0) + 1;
    saveUsers();
    res.set("X-RateLimit-Limit", String(plan.daily));
    res.set("X-RateLimit-Remaining", String(plan.daily - user.usage.requests));
    req.user = user;
    next();
  };
}

const handleAiError = (req, res, err, kind) => {
  // Don't charge the user's quota for requests that failed on our side.
  if (req.user && err?.status >= 500) { req.user.usage.requests--; req.user.usage[kind]--; saveUsers(); }
  if (err instanceof AIError) return fail(res, err.status, err.code, err.message);
  console.error(err);
  return fail(res, 500, "unexpectedError", "Something went wrong on our side.");
};

function saveDiscovered(people, user) {
  return people.filter((p) => !isRemoved(p)).map((p) => {
    const { match, ...record } = p;
    const saved = savePublicPerson({ ...record, savedBy: user?.email || "web-search" });
    return { ...(saved || record), match };
  });
}

// People who asked to be removed can't be looked up. The request isn't charged.
function refuseRemoved(req, res, kind) {
  if (req.user?.usage) { req.user.usage.requests--; if (kind !== "requests") req.user.usage[kind]--; saveUsers(); }
  return fail(res, 451, "personRemoved", "This person asked PeopleWire to remove their information, so we can't look them up.");
}

// ---- Endpoint handlers (shared by /v1 and the public demo) -------------------
const handlers = {
  people(req, res) {
    const r = searchPeople(req.query);
    res.json({ status: "ok", ...r });
  },
  person(req, res) {
    const p = getPerson(req.params.id);
    if (!p) return fail(res, 404, "personNotFound", `No person found with id '${req.params.id}'.`);
    res.json({ status: "ok", person: p });
  },
  topPeople(req, res) {
    const r = searchPeople({ ...req.query, q: "", sortBy: "influence", pageSize: req.query.pageSize || 10 });
    res.json({ status: "ok", totalResults: r.totalResults, people: r.people });
  },
  organizations(req, res) {
    const pool = req.query.type ? allPeople().filter((p) => p.type === req.query.type) : allPeople();
    const m = new Map();
    for (const p of pool) {
      const o = m.get(p.organization) || { name: p.organization, peopleCount: 0, types: new Set(), countries: new Set() };
      o.peopleCount++; o.types.add(p.type); o.countries.add(p.location.country);
      m.set(p.organization, o);
    }
    const organizations = [...m.values()].sort((a, b) => b.peopleCount - a.peopleCount).map((o) => ({ ...o, types: [...o.types], countries: [...o.countries] }));
    res.json({ status: "ok", totalResults: organizations.length, organizations });
  },
  facets(req, res) {
    res.json({ status: "ok", ...facets() });
  },
  async aiSearch(req, res) {
    try {
      const query = req.body?.query ?? req.query.query ?? req.query.q;
      const limit = req.body?.limit ?? req.query.limit;
      const r = await aiSearch(query, { limit });
      res.json({ status: "ok", ...r });
    } catch (err) { handleAiError(req, res, err, "ai"); }
  },
  async publicLookup(req, res) {
    try {
      const name = req.body?.name ?? req.query.name;
      const context = req.body?.context ?? req.query.context;
      if (name && isRemoved({ name })) return refuseRemoved(req, res, "lookups");
      const profile = await publicLookup(name, context);
      res.json({ status: "ok", profile });
    } catch (err) { handleAiError(req, res, err, "lookups"); }
  },
  // Live web people search. Everyone found is saved, so the database grows with every search.
  async discover(req, res) {
    try {
      const query = req.body?.query ?? req.query.query ?? req.query.q;
      const r = await webDiscover(query, { limit: req.body?.limit ?? req.query.limit });
      res.json({ status: "ok", mode: "web", ...r, totalResults: r.people.length, people: saveDiscovered(r.people, req.user) });
    } catch (err) { handleAiError(req, res, err, "lookups"); }
  },
  // One box for everything: routes to people discovery or a tip sheet.
  async ask(req, res) {
    try {
      const query = String(req.body?.query ?? req.query.query ?? req.query.q ?? "").trim();
      if (!query) return fail(res, 400, "parameterMissing", "The 'query' parameter is required.");
      const route = await classifyRequest(query);
      if (route.intent === "briefing") {
        if (route.publicFigure === false && isRemoved({ name: route.subject })) return refuseRemoved(req, res, "lookups");
        const sheet = await tipSheet(query, { subject: route.subject, hours: route.hours, context: route.context, publicFigure: route.publicFigure });
        return res.json({ status: "ok", mode: "tipsheet", interpretation: route.interpretation, tipsheet: sheet });
      }
      const r = await webDiscover(query, { limit: req.body?.limit ?? req.query.limit });
      res.json({ status: "ok", mode: "web", interpretation: r.interpretation, totalResults: r.people.length, people: saveDiscovered(r.people, req.user) });
    } catch (err) { handleAiError(req, res, err, "lookups"); }
  },
  async tipSheet(req, res) {
    try {
      const request = req.body?.request ?? req.query.request ?? req.query.q;
      const sheet = await tipSheet(request);
      if (sheet.isPublicFigure === false && isRemoved({ name: sheet.subject })) return fail(res, 451, "personRemoved", "This person asked PeopleWire to remove their information, so we can't brief on them.");
      res.json({ status: "ok", tipsheet: sheet });
    } catch (err) { handleAiError(req, res, err, "lookups"); }
  },
  savePublic(req, res) {
    const profile = req.body?.profile;
    if (!profile?.name) return fail(res, 400, "parameterMissing", "Send the 'profile' object returned by /v1/public/lookup.");
    if (profile.found === false) return fail(res, 422, "notFound", "This lookup found no one to save.");
    const person = savePublicPerson({ ...profileToPerson(profile), savedBy: req.user?.email });
    if (!person) return fail(res, 451, "personRemoved", "This person asked PeopleWire to remove their information, so they can't be saved.");
    res.status(201).json({ status: "ok", person });
  },
};

// ---- Public API v1 (API key required) ----------------------------------------
const v1 = express.Router();
v1.get("/people", requireKey(), handlers.people);
v1.get("/top-people", requireKey(), handlers.topPeople);
v1.get("/organizations", requireKey(), handlers.organizations);
v1.get("/facets", requireKey(), handlers.facets);
v1.get("/ai/search", requireKey("ai"), handlers.aiSearch);
v1.post("/ai/search", requireKey("ai"), handlers.aiSearch);
v1.get("/public/lookup", requireKey("lookups"), handlers.publicLookup);
v1.post("/public/lookup", requireKey("lookups"), handlers.publicLookup);
v1.post("/public/save", requireKey(), handlers.savePublic);
v1.get("/tipsheet", requireKey("lookups"), handlers.tipSheet);
v1.get("/people/discover", requireKey("lookups"), handlers.discover);
v1.post("/people/discover", requireKey("lookups"), handlers.discover);
v1.get("/ask", requireKey("lookups"), handlers.ask);
v1.post("/ask", requireKey("lookups"), handlers.ask);
v1.get("/people/:id", requireKey(), handlers.person);
v1.post("/tipsheet", requireKey("lookups"), handlers.tipSheet);
v1.get("/account", requireKey(), (req, res) => res.json({ status: "ok", account: publicUser(req.user) }));
v1.use((req, res) => fail(res, 404, "endpointNotFound", `Unknown endpoint ${req.method} /v1${req.path}. See /docs.`));
app.use("/v1", v1);

// ---- Website API (auth, demo) -----------------------------------------------
const site = express.Router();
const demoLimit = ipLimit(30, 60 * 60 * 1000);
site.get("/demo/people", demoLimit, (req, res) => handlers.people({ query: { ...req.query, pageSize: Math.min(10, Number(req.query.pageSize) || 10) } }, res));
site.get("/demo/people/:id", demoLimit, handlers.person);
site.get("/demo/facets", handlers.facets);
site.post("/demo/ai-search", ipLimit(10, 60 * 60 * 1000), (req, res) => handlers.aiSearch({ query: req.query, body: { ...req.body, limit: Math.min(8, Number(req.body?.limit) || 8) } }, res));

site.get("/status", (req, res) => res.json({ status: "ok", ai: aiEnabled(), billing: billingEnabled(), email: emailEnabled(), legal: { company: process.env.COMPANY_LEGAL_NAME || null, state: process.env.LEGAL_STATE || null, contact: process.env.CONTACT_EMAIL || null }, connectors: connectors(), people: allPeople().length, types: PERSON_TYPES, plans: PLANS }));

site.post("/auth/register", (req, res) => {
  const { name, email, password, company } = req.body || {};
  if (!name || !email || !password) return fail(res, 400, "parameterMissing", "Name, email and password are required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, "parameterInvalid", "Please enter a valid email address.");
  if (String(password).length < 8) return fail(res, 400, "parameterInvalid", "Password must be at least 8 characters.");
  if (findUserByEmail(email)) return fail(res, 409, "accountExists", "An account with this email already exists. Log in instead.");
  const { salt, hash } = hashPassword(password);
  const user = addUser({
    name: String(name).slice(0, 100), email: email.toLowerCase(), company: String(company || "").slice(0, 100),
    salt, hash, apiKey: newApiKey(), plan: "developer", createdAt: new Date().toISOString(),
    usage: { date: today(), requests: 0, ai: 0, lookups: 0 },
  });
  res.status(201).json({ status: "ok", account: publicUser(user) });
});

site.post("/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  const user = email && findUserByEmail(email);
  if (!user || !password) return fail(res, 401, "invalidCredentials", "Incorrect email or password.");
  const { hash } = hashPassword(password, user.salt);
  if (!crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.hash, "hex"))) return fail(res, 401, "invalidCredentials", "Incorrect email or password.");
  if (user.disabled) return fail(res, 403, "accountDisabled", "This account has been disabled. Contact PeopleWire.");
  res.json({ status: "ok", account: publicUser(user) });
});

// ---- Password reset ------------------------------------------------------------
const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

site.post("/auth/forgot", ipLimit(5, 60 * 60 * 1000), async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email) return fail(res, 400, "parameterMissing", "Enter your email address.");
  if (!emailEnabled()) return fail(res, 503, "emailDisabled", "Password reset by email isn't available yet. Please use the contact form and we'll reset it for you.");
  const generic = { status: "ok", message: "If an account exists for that email, we've sent a link to reset your password. It works for 1 hour." };
  const user = findUserByEmail(email);
  // Same answer whether or not the account exists, so this can't be used to discover customers.
  if (!user || user.disabled || user.role === "admin") return res.json(generic);
  const token = crypto.randomBytes(32).toString("hex");
  user.reset = { hash: sha256(token), expires: Date.now() + 60 * 60 * 1000 };
  saveUsers();
  const link = `${siteUrl(req)}/reset-password?email=${encodeURIComponent(user.email)}&token=${token}`;
  try {
    await sendEmail({
      to: user.email,
      subject: "Reset your PeopleWire password",
      text: `Hi ${user.name},\n\nSomeone (hopefully you) asked to reset your PeopleWire password. Open this link within 1 hour to choose a new one:\n\n${link}\n\nIf you didn't ask for this, ignore this email; your password won't change.`,
      html: `<p>Hi ${escHtml(user.name)},</p><p>Someone (hopefully you) asked to reset your PeopleWire password. Click the button within 1 hour to choose a new one:</p><p><a href="${link}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Reset my password</a></p><p style="color:#666;font-size:13px">If you didn't ask for this, ignore this email; your password won't change.</p>`,
    });
  } catch (err) {
    console.error("Reset email failed:", err.message);
    return fail(res, 502, "emailFailed", "We couldn't send the email right now. Please try again in a few minutes.");
  }
  res.json(generic);
});

site.post("/auth/reset", ipLimit(10, 60 * 60 * 1000), (req, res) => {
  const { email, token, password } = req.body || {};
  const user = email && findUserByEmail(String(email));
  const valid = user?.reset && user.reset.expires > Date.now() && token && crypto.timingSafeEqual(Buffer.from(sha256(token)), Buffer.from(user.reset.hash));
  if (!valid) return fail(res, 400, "resetInvalid", "This reset link is invalid or has expired. Ask for a new one.");
  if (String(password || "").length < 8) return fail(res, 400, "parameterInvalid", "Password must be at least 8 characters.");
  Object.assign(user, hashPassword(String(password)));
  delete user.reset;
  saveUsers();
  res.json({ status: "ok", account: publicUser(user) });
});

// ---- Removal requests (privacy) ---------------------------------------------------
site.post("/removal-request", ipLimit(5, 60 * 60 * 1000), (req, res) => {
  const { name, email, details, relationship } = req.body || {};
  if (!name || !email) return fail(res, 400, "parameterMissing", "Your name and email are required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, "parameterInvalid", "Please enter a valid email address.");
  const lead = { type: "removal", name: String(name).slice(0, 200), email: String(email).slice(0, 200), relationship: String(relationship || "self").slice(0, 50), message: String(details || "").slice(0, 2000), at: new Date().toISOString(), status: "open" };
  addLead(lead);
  notifyOwner(`Removal request: ${lead.name}`, `${lead.name} (${lead.email}, ${lead.relationship}) asked to be removed.\n\n${lead.message}\n\nHandle it on your Admin page.`, lead.email);
  res.json({ status: "ok", message: "Thanks. We've received your request and will respond within 30 days, usually much sooner." });
});

site.post("/account/rotate-key", requireKey(), (req, res) => {
  if (req.user.role === "admin" && process.env.ADMIN_API_KEY) return fail(res, 400, "parameterInvalid", "Your key is set by ADMIN_API_KEY in your host's settings. Change it there.");
  req.user.apiKey = newApiKey();
  saveUsers();
  res.json({ status: "ok", account: publicUser(req.user) });
});

// ---- Owner admin -------------------------------------------------------------
function requireAdmin(req, res, next) {
  const key = req.get("X-Api-Key") || (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const user = key && findUserByKey(key);
  if (!user || user.role !== "admin") return fail(res, 403, "forbidden", "Admin access only.");
  req.user = user;
  next();
}

function adminUser(u) {
  return { ...publicUser(u), stripeCustomerId: u.stripe?.customerId || null, disabled: !!u.disabled, role: u.role || "customer", notes: u.notes || "", totals: u.totals || { requests: 0, ai: 0, lookups: 0 }, lastActiveAt: u.lastActiveAt || null, activity: (u.activity || []).slice(0, 25) };
}

const findUserByEmailParam = (req, res) => {
  const u = findUserByEmail(String(req.params.email || ""));
  if (!u) fail(res, 404, "notFound", "No account with that email.");
  return u;
};

site.get("/admin/overview", requireAdmin, (req, res) => {
  const users = allUsers().map(adminUser).sort((a, b) => (b.lastActiveAt || b.createdAt || "").localeCompare(a.lastActiveAt || a.createdAt || ""));
  const t = today();
  const sum = (k) => allUsers().reduce((n, u) => n + (u.usage?.date === t ? u.usage[k] || 0 : 0), 0);
  res.json({
    status: "ok", storage: storageMode(), plans: PLANS,
    stats: { accounts: users.length, activeToday: allUsers().filter((u) => u.usage?.date === t && u.usage.requests > 0).length, requestsToday: sum("requests"), webSearchesToday: sum("lookups"), aiSearchesToday: sum("ai"), savedPeople: allPeople().filter((p) => p.source === "public_web").length },
    users, leads: [...allLeads()].reverse(), removed: [...removedPeople()].reverse(), email: emailEnabled(),
  });
});

site.get("/admin/removed", requireAdmin, (req, res) => res.json({ status: "ok", removed: removedPeople() }));

site.post("/admin/remove-person", requireAdmin, (req, res) => {
  const name = String(req.body?.name || "").trim();
  const id = String(req.body?.id || "").trim();
  if (!name && !id) return fail(res, 400, "parameterMissing", "Enter the person's name.");
  const r = removePerson({ id, name });
  const at = req.body?.requestAt;
  const lead = at && allLeads().find((l) => l.type === "removal" && l.at === at);
  if (lead) { lead.status = "done"; lead.doneAt = new Date().toISOString(); saveLeads(); }
  res.json({ status: "ok", ...r });
});

site.post("/admin/users", requireAdmin, (req, res) => {
  const { name, email, company, plan, notes } = req.body || {};
  if (!name || !email) return fail(res, 400, "parameterMissing", "Name and email are required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, "parameterInvalid", "Please enter a valid email address.");
  if (findUserByEmail(email)) return fail(res, 409, "accountExists", "An account with this email already exists.");
  if (plan && !PLANS[plan]) return fail(res, 400, "parameterInvalid", "Unknown plan.");
  const password = crypto.randomBytes(6).toString("base64url");
  const user = addUser({
    name: String(name).slice(0, 100), email: email.toLowerCase(), company: String(company || "").slice(0, 100), notes: String(notes || "").slice(0, 500),
    ...hashPassword(password), apiKey: newApiKey(), plan: plan || "business", createdAt: new Date().toISOString(), createdBy: req.user.email,
    usage: { date: today(), requests: 0, ai: 0, lookups: 0 },
  });
  res.status(201).json({ status: "ok", user: adminUser(user), password });
});

site.patch("/admin/users/:email", requireAdmin, (req, res) => {
  const u = findUserByEmailParam(req, res); if (!u) return;
  const { plan, disabled, notes } = req.body || {};
  if (plan !== undefined) { if (!PLANS[plan]) return fail(res, 400, "parameterInvalid", "Unknown plan."); u.plan = plan; }
  if (disabled !== undefined) { if (u.role === "admin") return fail(res, 400, "parameterInvalid", "You can't disable the owner account."); u.disabled = !!disabled; }
  if (notes !== undefined) u.notes = String(notes).slice(0, 500);
  saveUsers();
  res.json({ status: "ok", user: adminUser(u) });
});

site.post("/admin/users/:email/rotate-key", requireAdmin, (req, res) => {
  const u = findUserByEmailParam(req, res); if (!u) return;
  if (u.role === "admin" && process.env.ADMIN_API_KEY) return fail(res, 400, "parameterInvalid", "The owner key is set by ADMIN_API_KEY in your host's settings. Change it there.");
  u.apiKey = newApiKey();
  saveUsers();
  res.json({ status: "ok", user: adminUser(u) });
});

site.post("/admin/users/:email/reset-password", requireAdmin, (req, res) => {
  const u = findUserByEmailParam(req, res); if (!u) return;
  if (u.role === "admin") return fail(res, 400, "parameterInvalid", "The owner password is set by ADMIN_PASSWORD in your host's settings.");
  const password = crypto.randomBytes(6).toString("base64url");
  Object.assign(u, hashPassword(password));
  saveUsers();
  res.json({ status: "ok", password });
});

// ---- Billing (Stripe) ----------------------------------------------------------
// STRIPE_SECRET_KEY turns on self-serve checkout for the Business plan.
// STRIPE_WEBHOOK_SECRET lets Stripe tell us about renewals, failed payments and
// cancellations (endpoint: /api/stripe/webhook).
let stripeClient = null;
const billingEnabled = () => Boolean(process.env.STRIPE_SECRET_KEY);
async function stripe() {
  if (!billingEnabled()) return null;
  if (!stripeClient) {
    const { default: Stripe } = await import("stripe");
    const opts = {};
    if (process.env.STRIPE_API_HOST) Object.assign(opts, { host: process.env.STRIPE_API_HOST, port: Number(process.env.STRIPE_API_PORT || 443), protocol: process.env.STRIPE_API_PROTOCOL || "https" });
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY, opts);
  }
  return stripeClient;
}

// Website-only auth: identifies the logged-in user without counting API usage.
function requireUser(req, res, next) {
  const key = req.get("X-Api-Key") || (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const user = key && findUserByKey(key);
  if (!user) return fail(res, 401, "apiKeyInvalid", "Please log in again.");
  if (user.disabled) return fail(res, 401, "apiKeyDisabled", "Your account has been disabled.");
  req.user = user;
  next();
}

const siteUrl = (req) => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const ACTIVE = new Set(["active", "trialing", "past_due"]);

function applySubscription(user, { customerId, subscriptionId, status }) {
  const wasActive = ACTIVE.has(user.stripe?.status);
  if (!wasActive && ACTIVE.has(status)) notifyOwner(`New subscriber: ${user.name}`, `${user.name} (${user.email}${user.company ? ", " + user.company : ""}) just subscribed to Business.`);
  if (wasActive && status === "canceled") notifyOwner(`Subscription canceled: ${user.name}`, `${user.name} (${user.email}) canceled their Business subscription.`);
  user.stripe = { ...(user.stripe || {}), customerId: customerId || user.stripe?.customerId, subscriptionId: subscriptionId || user.stripe?.subscriptionId, status, updatedAt: new Date().toISOString() };
  if (ACTIVE.has(status)) { if (user.plan === "developer") user.plan = "business"; }
  else if (user.plan === "business") user.plan = "developer";
  saveUsers();
}

const findUserByStripe = (customerId, subscriptionId) =>
  allUsers().find((u) => u.stripe && ((subscriptionId && u.stripe.subscriptionId === subscriptionId) || (customerId && u.stripe.customerId === customerId)));

site.post("/billing/checkout", requireUser, async (req, res) => {
  const s = await stripe();
  if (!s) return fail(res, 503, "billingDisabled", "Online payments aren't set up yet. Use the contact form instead.");
  const u = req.user;
  if (u.role === "admin") return fail(res, 400, "parameterInvalid", "The owner account doesn't need a subscription.");
  if (u.plan !== "developer" && ACTIVE.has(u.stripe?.status)) return fail(res, 409, "alreadySubscribed", "You already have an active subscription. Use Manage billing to change it.");
  const plan = PLANS.business;
  try {
    const session = await s.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: plan.price * 100, recurring: { interval: "month" }, product_data: { name: `PeopleWire ${plan.name}` } } }],
      ...(u.stripe?.customerId ? { customer: u.stripe.customerId } : { customer_email: u.email }),
      client_reference_id: u.email,
      metadata: { email: u.email, plan: "business" },
      subscription_data: { metadata: { email: u.email, plan: "business" } },
      allow_promotion_codes: true,
      success_url: `${siteUrl(req)}/account?upgraded=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl(req)}/pricing?canceled=1`,
    });
    res.json({ status: "ok", url: session.url });
  } catch (err) {
    console.error("Stripe checkout failed:", err.message);
    fail(res, 502, "billingError", "Couldn't start checkout. Please try again in a minute.");
  }
});

// Called when the customer comes back from Stripe, so the upgrade shows right
// away even if the webhook hasn't arrived yet.
site.post("/billing/confirm", requireUser, async (req, res) => {
  const s = await stripe();
  const id = String(req.body?.sessionId || "");
  if (!s || !id) return fail(res, 400, "parameterMissing", "Missing checkout session.");
  try {
    const session = await s.checkout.sessions.retrieve(id, { expand: ["subscription"] });
    if (session.client_reference_id !== req.user.email) return fail(res, 403, "forbidden", "This checkout belongs to a different account.");
    if (session.status === "complete" && session.subscription) {
      const sub = session.subscription;
      applySubscription(req.user, { customerId: session.customer, subscriptionId: sub.id || sub, status: sub.status || "active" });
    }
    res.json({ status: "ok", account: publicUser(req.user) });
  } catch (err) {
    console.error("Stripe confirm failed:", err.message);
    fail(res, 502, "billingError", "Couldn't confirm the payment yet. Refresh in a minute.");
  }
});

site.post("/billing/portal", requireUser, async (req, res) => {
  const s = await stripe();
  if (!s || !req.user.stripe?.customerId) return fail(res, 400, "parameterInvalid", "No billing account found.");
  try {
    const portal = await s.billingPortal.sessions.create({ customer: req.user.stripe.customerId, return_url: `${siteUrl(req)}/account` });
    res.json({ status: "ok", url: portal.url });
  } catch (err) {
    console.error("Stripe portal failed:", err.message);
    fail(res, 502, "billingError", "Couldn't open billing. In Stripe, open Settings → Billing → Customer portal and click Save once, then try again.");
  }
});

async function stripeWebhook(req, res) {
  const s = await stripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!s || !secret) return res.status(503).send("Billing webhooks are not configured.");
  let event;
  try {
    event = s.webhooks.constructEvent(req.body, req.get("stripe-signature") || "", secret);
  } catch (err) {
    return res.status(400).send(`Webhook signature check failed: ${err.message}`);
  }
  const o = event.data.object;
  if (event.type === "checkout.session.completed" && o.mode === "subscription") {
    const user = findUserByEmail(String(o.client_reference_id || o.metadata?.email || ""));
    if (user) applySubscription(user, { customerId: o.customer, subscriptionId: o.subscription, status: "active" });
  } else if (event.type.startsWith("customer.subscription.")) {
    const user = findUserByStripe(o.customer, o.id) || findUserByEmail(String(o.metadata?.email || ""));
    if (user) applySubscription(user, { customerId: o.customer, subscriptionId: o.id, status: event.type === "customer.subscription.deleted" ? "canceled" : o.status });
  }
  res.json({ received: true });
}

site.post("/contact-sales", ipLimit(5, 60 * 60 * 1000), (req, res) => {
  const { name, email, company, message, plan } = req.body || {};
  if (!name || !email) return fail(res, 400, "parameterMissing", "Name and email are required.");
  addLead({ name, email, company, message: String(message || "").slice(0, 2000), plan, at: new Date().toISOString() });
  notifyOwner(`Sales request from ${name}`, `Name: ${name}\nEmail: ${email}\nCompany: ${company || "-"}\nPlan: ${plan || "-"}\n\n${message || ""}`, email);
  res.json({ status: "ok", message: "Thanks! Our team will be in touch within one business day." });
});
app.use("/api", site);

// ---- Static website ----------------------------------------------------------
const pub = path.join(here, "..", "public");
app.use(express.static(pub, { extensions: ["html"] }));
app.use((req, res) => res.status(404).sendFile(path.join(pub, "404.html")));

const PORT = Number(process.env.PORT || 3000);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => flushDb().finally(() => process.exit(0)));
app.listen(PORT, () => {
  console.log(`PeopleWire running at http://localhost:${PORT}`);
  if (storageMode() !== "database") console.log("  Storage: temporary files (set DATABASE_URL to keep accounts across restarts)");
  console.log(`  ${allPeople().length} people loaded · AI search ${aiEnabled() ? "ENABLED" : "disabled (set ANTHROPIC_API_KEY to enable)"}`);
});
