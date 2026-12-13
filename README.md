# PeopleWire: people-intelligence API for PR & marketing

A NewsAPI-style platform focused on **people**: journalists, creators, influencers, podcasters, executives, analysts and spokespeople.

- **Website**: landing page with a live AI demo, Explorer app, docs, pricing, sign-up/login, account dashboard with API key and usage.
- **REST API** (`/v1/...`): API-key auth, daily rate limits per plan, NewsAPI-style JSON responses (`status`, `totalResults`, `people`).
- **AI search** (Claude): describe who you need in plain English; Claude ranks matches from the database and gives a reason for each.
- **Public Lookup** (Claude + live web search): research any public figure's *professional* profile (role, outlet, beats, public socials, recent coverage, pitch angles), with sources. Results can be saved into your database.

## Run it

```bash
npm install
cp .env.example .env        # then paste your ANTHROPIC_API_KEY into .env
npm start                   # http://localhost:3000
```

Without `ANTHROPIC_API_KEY`, everything still works except Public Lookup, and AI search falls back to keyword search.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/people` | Search + filters (`q, type, topics, country, city, organization, language, minFollowers, minInfluence, source, sortBy, page, pageSize`) |
| GET | `/v1/people/{id}` | One profile |
| GET | `/v1/top-people` | Most influential, filterable |
| GET/POST | `/v1/ai/search` | Natural-language search (`query`, `limit`) |
| GET/POST | `/v1/public/lookup` | Web research on a public figure (`name`, `context`) |
| POST | `/v1/public/save` | Save a lookup result to the database |
| GET | `/v1/organizations`, `/v1/facets`, `/v1/account` | Reference data, your usage |

Full docs are at `/docs` once the app is running.

## Data

`data/people.json` holds **320 fictional sample profiles** made by `npm run seed`. Replace it with your own or licensed data in the same shape (see "The Person object" in the docs). Users, leads and saved public profiles are stored as JSON files in `data/`. Move them to a real database (Postgres, for example) before production.

## Project layout

```
src/server.js   Express app: auth, API keys, rate limits, routes
src/search.js   Filtering & keyword relevance
src/ai.js       Claude AI search + Public Lookup (web search tool)
src/store.js    JSON-file persistence
public/         Website (HTML/CSS/JS, no build step)
scripts/        Sample data generator
```

## Before going live

- Put it behind HTTPS and replace the JSON stores with a database.
- Add payments (e.g. Stripe) to the pricing page; upgrades currently go to a "contact sales" form.
- Review Public Lookup's usage policy (`LOOKUP_INSTRUCTIONS` in `src/ai.js`) with counsel for your markets (GDPR/CCPA).
