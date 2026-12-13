// Tiny JSON-file persistence layer. Swap for Postgres/SQLite when you outgrow it.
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
}

// ---- People -------------------------------------------------------------
// people.json = core dataset; public-people.json = profiles saved from Public Lookup.
let basePeople = readJson("people.json", []);
let publicPeople = readJson("public-people.json", []);

export function allPeople() {
  return [...publicPeople, ...basePeople];
}

export function getPerson(id) {
  return allPeople().find((p) => p.id === id || p.slug === id) || null;
}

export function savePublicPerson(person) {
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
export function addLead(lead) {
  const leads = readJson("leads.json", []);
  leads.push(lead);
  writeJson("leads.json", leads);
}
