# PeopleWire: people-intelligence API for PR & marketing

A NewsAPI-style platform focused on **people**: journalists, creators, influencers, podcasters, executives, analysts and spokespeople.

- **Website**: landing page with a live AI demo, Explorer app, docs, pricing, sign-up/login, account dashboard with API key and usage.
- **REST API** (`/v1/...`): API-key auth, daily rate limits per plan, NewsAPI-style JSON responses (`status`, `totalResults`, `people`).
- **Live web search** (`/v1/ask`): one box for everything. "Fashion editors in Paris" finds **real people on the live web** (sourced), and everyone found is saved, so the database grows without limit. "Everything on Kim Kardashian in the last 24 hours" builds a **PR tip sheet** (key developments, social highlights, brand mentions, sentiment, PR angles, watch-outs, sources), which you can copy or print to PDF.
- **Database AI search** (Claude): natural-language search over the people saved in your database.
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
| POST | `/v1/ask` | Smart live-web request: finds people or builds a tip sheet |
| POST | `/v1/people/discover` | Find real people on the web matching a description (auto-saved) |
| POST | `/v1/tipsheet` | Live PR tip sheet on a public figure or brand |
| GET/POST | `/v1/ai/search` | Natural-language search over the saved database (`query`, `limit`) |
| GET/POST | `/v1/public/lookup` | Web research on a public figure (`name`, `context`) |
| POST | `/v1/public/save` | Save a lookup result to the database |
| GET | `/v1/organizations`, `/v1/facets`, `/v1/account` | Reference data, your usage |

Full docs are at `/docs` once the app is running.

## Owner account and permanent storage

- `ADMIN_EMAIL` + `ADMIN_PASSWORD`: your owner login. It is recreated on every start and gets the **Admin** dashboard at `/admin` (all accounts, usage, activity, contact-sales requests, and a form to create customer API keys).
- `ADMIN_API_KEY` (optional, 24+ characters): makes your own API key fixed forever.
- `DATABASE_URL`: a Postgres connection string (a free Neon or Supabase database works). Accounts, keys, leads and saved people are kept there, so they survive restarts. Without it, they're stored in files that free hosts erase on restart.

## Payments (optional)

- `STRIPE_SECRET_KEY`: turns on "Subscribe" for the Business plan ($399/month via Stripe Checkout). Customers can update cards or cancel through Stripe's billing portal from their Account page.
- `STRIPE_WEBHOOK_SECRET`: signing secret for a Stripe webhook pointed at `https://YOUR-SITE/api/stripe/webhook` with the events `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`. It keeps plans in step with renewals, failed payments and cancellations.

## Email, password reset and legal pages

- `BREVO_API_KEY` (free plan, one verified sender, no domain needed) **or** `RESEND_API_KEY` (needs a verified domain), plus `EMAIL_FROM` (the verified sender) and optional `EMAIL_FROM_NAME`. This turns on "Forgot password?" and emails you about new subscriptions, sales leads and removal requests (`NOTIFY_EMAIL`, defaults to `ADMIN_EMAIL`). `PUBLIC_URL` sets the site address used in reset links.
- `COMPANY_LEGAL_NAME`, `LEGAL_STATE`, `CONTACT_EMAIL` fill in the Terms (`/terms`) and Privacy (`/privacy`) pages. They are starting drafts: have a lawyer review them.
- People can ask to be removed at `/privacy#removal`. Requests appear on the Admin page, where **Remove** deletes the saved profile and blocks the name from future lookups.

## Social media connectors (optional)

Set any of these to add official-API social data to tip sheets and lookups. Each one is optional; the account page shows which are on.

| Platform | Environment variables |
|---|---|
| YouTube | `YOUTUBE_API_KEY` |
| Bluesky | none for profiles; `BLUESKY_HANDLE` + `BLUESKY_APP_PASSWORD` for post search |
| Instagram (business/creator accounts) | `META_ACCESS_TOKEN` + `IG_BUSINESS_ACCOUNT_ID` (optional `META_GRAPH_VERSION`) |
| X | `X_BEARER_TOKEN` (paid API) |
| Reddit | `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET` |

## Data

The people database starts empty and fills with real people as you search the live web (they're saved automatically). You can also add a licensed dataset as `data/people.json` in the same shape (see "The Person object" in the docs). Accounts, leads and saved people are stored in `data/` and, with `DATABASE_URL` set, in Postgres.

## Project layout

```
src/server.js   Express app: auth, API keys, rate limits, routes
src/search.js   Filtering & keyword relevance
src/ai.js       Claude AI search + Public Lookup (web search tool)
src/store.js    JSON-file persistence
public/         Website (HTML/CSS/JS, no build step)
```

## Before going live

- Put it behind HTTPS and replace the JSON stores with a database.
- Add payments (e.g. Stripe) to the pricing page; upgrades currently go to a "contact sales" form.
- Review Public Lookup's usage policy (`LOOKUP_INSTRUCTIONS` in `src/ai.js`) with counsel for your markets (GDPR/CCPA).
