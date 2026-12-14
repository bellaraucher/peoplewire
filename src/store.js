// JSON-file persistence, mirrored to Postgres when DATABASE_URL is set.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || path.join(here, "..", "data");

const file = (name) => path.join(DATA_DIR, name);

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = file(name) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file(name));
  queueDbWrite(name, value);
}

// ---- Optional permanent storage (Postgres) ---------------------------------
// Free hosts like Render's free plan wipe local files on every restart. With
// DATABASE_URL set (e.g. a free Neon or Supabase Postgres), users, leads and
// saved people are also written to the database and reloaded on startup.
let pool = null;
const pending = new Map();
let flushTimer = null;

function queueDbWrite(name, value) {
  if (!pool) return;
  pending.set(name, value);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushDb, 300);
}

export async function flushDb() {
  if (!pool || !pending.size) return;
  const batch = [...pending];
  pending.clear();
  for (const [name, value] of batch) {
    try {
      await pool.query(
        "INSERT INTO pw_store (name, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
        [name, JSON.stringify(value)],
      );
    } catch (err) {
      console.error(`Database save failed for ${name}:`, err.message);
      if (!pending.has(name)) pending.set(name, value);
    }
  }
}

export const storageMode = () => (pool ? "database" : "temporary");

export async function initStore() {
  const url = process.env.DATABASE_URL;
  if (!url) return;
  try {
    await connectDb(url);
  } catch (err) {
    pool = null;
    console.error("  Could not connect to DATABASE_URL, using temporary storage:", err.message);
  }
}

async function connectDb(url) {
  // Hosted Postgres links (Neon, Supabase) say sslmode=require. The pg driver
  // already treats that as full certificate checking and prints a warning about
  // it, so spell it out to keep the logs clean.
  url = url.replace(/([?&])sslmode=(require|prefer|verify-ca)\b/, "$1sslmode=verify-full");
  const { default: pg } = await import("pg");
  const local = /localhost|127\.0\.0\.1/.test(url) || /sslmode=disable/.test(url);
  pool = new pg.Pool({ connectionString: url, max: 3, ssl: local ? false : { rejectUnauthorized: false } });
  pool.on("error", (err) => console.error("Database error:", err.message));
  await pool.query("CREATE TABLE IF NOT EXISTS pw_store (name text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())");
  const { rows } = await pool.query("SELECT name, data FROM pw_store");
  const saved = Object.fromEntries(rows.map((r) => [r.name, r.data]));
  if (saved["users.json"]) users = saved["users.json"]; else queueDbWrite("users.json", users);
  if (saved["public-people.json"]) publicPeople = saved["public-people.json"]; else queueDbWrite("public-people.json", publicPeople);
  if (saved["leads.json"]) leads = saved["leads.json"]; else queueDbWrite("leads.json", leads);
  if (saved["removed-people.json"]) removed = saved["removed-people.json"]; else queueDbWrite("removed-people.json", removed);
  await flushDb();
  console.log(`  Permanent storage: database (${users.length} accounts loaded)`);
}

// ---- People -------------------------------------------------------------
// public-people.json = real people saved from web searches and lookups.
// people.json (optional) = a licensed dataset in the same shape, if you add one.
let basePeople = readJson("people.json", []);
let publicPeople = readJson("public-people.json", []);

export function allPeople() {
  return [...publicPeople, ...basePeople];
}

export function getPerson(id) {
  return allPeople().find((p) => p.id === id || p.slug === id) || null;
}

// People who asked to be removed. They are deleted from the database and never
// saved again.
let removed = readJson("removed-people.json", []);
const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
export const isRemoved = (person) => removed.some((r) => (r.slug && r.slug === person.slug) || (r.name && norm(r.name) === norm(person.name)));
export const removedPeople = () => removed;

export function removePerson({ id, name }) {
  const hit = publicPeople.filter((p) => (id && (p.id === id || p.slug === id)) || (name && norm(p.name) === norm(name)));
  publicPeople = publicPeople.filter((p) => !hit.includes(p));
  const entry = { name: name || hit[0]?.name || id, slug: hit[0]?.slug || null, removedAt: new Date().toISOString() };
  if (!isRemoved(entry)) removed.push(entry);
  writeJson("public-people.json", publicPeople);
  writeJson("removed-people.json", removed);
  return { removedCount: hit.length, entry };
}

export function savePublicPerson(person) {
  if (isRemoved(person)) return null;
  const existing = publicPeople.findIndex((p) => p.slug === person.slug);
  if (existing >= 0) {
    person.id = publicPeople[existing].id;
    publicPeople[existing] = person;
  } else {
    person.id = `pw_pub_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
    publicPeople.unshift(person);
  }
  writeJson("public-people.json", publicPeople);
  return person;
}

// ---- Users --------------------------------------------------------------
let users = readJson("users.json", []);

export const findUserByEmail = (email) => users.find((u) => u.email === email.toLowerCase());
export const findUserByKey = (key) => users.find((u) => u.apiKey === key);

export function addUser(user) {
  users.push(user);
  writeJson("users.json", users);
  return user;
}

export function saveUsers() {
  writeJson("users.json", users);
}

// ---- Leads (contact sales) ------------------------------------------------
let leads = readJson("leads.json", []);

export function addLead(lead) {
  leads.push(lead);
  writeJson("leads.json", leads);
}

export const allLeads = () => leads;
export const saveLeads = () => writeJson("leads.json", leads);
export const allUsers = () => users;
