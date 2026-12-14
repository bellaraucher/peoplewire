// Official social-platform connectors. Each one is switched on by setting its key(s) in the
// environment; anything not configured is skipped. No scraping: only documented, official APIs.
//
//   YouTube Data API v3 ........ YOUTUBE_API_KEY
//   Bluesky (AT Protocol) ...... no key for profiles; BLUESKY_HANDLE + BLUESKY_APP_PASSWORD for post search
//   Instagram (Meta Graph API) . META_ACCESS_TOKEN + IG_BUSINESS_ACCOUNT_ID  (Business Discovery: business/creator accounts)
//   X API v2 ................... X_BEARER_TOKEN
//   Reddit API ................. REDDIT_CLIENT_ID + REDDIT_CLIENT_SECRET

const env = (k) => (process.env[k] || "").trim();
const TIMEOUT = 12000;
const UA = "PeopleWire/1.0 (people intelligence for PR)";
const GRAPH = () => `https://graph.facebook.com/${env("META_GRAPH_VERSION") || "v21.0"}`;

export function connectors() {
  return {
    youtube: Boolean(env("YOUTUBE_API_KEY")),
    bluesky: true,
    blueskySearch: Boolean(env("BLUESKY_HANDLE") && env("BLUESKY_APP_PASSWORD")),
    instagram: Boolean(env("META_ACCESS_TOKEN") && env("IG_BUSINESS_ACCOUNT_ID")),
    x: Boolean(env("X_BEARER_TOKEN")),
    reddit: Boolean(env("REDDIT_CLIENT_ID") && env("REDDIT_CLIENT_SECRET")),
  };
}

async function getJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { "User-Agent": UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(TIMEOUT) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 200) }; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.detail || body?.title || body?.message || body?.raw || `HTTP ${res.status}`;
    throw new Error(`${res.status} ${msg}`);
  }
  return body;
}

const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const clip = (s, n = 280) => (String(s || "").length > n ? String(s).slice(0, n - 1) + "…" : String(s || ""));

// ---- handle extraction -------------------------------------------------------
export function handleFrom(platform, value) {
  if (!value) return null;
  const v = String(value).trim();
  const patterns = {
    x: /(?:x\.com|twitter\.com)\/(?:#!\/)?@?([A-Za-z0-9_]{1,15})/i,
    instagram: /instagram\.com\/([A-Za-z0-9_.]{1,30})/i,
    youtube: /youtube\.com\/(@[A-Za-z0-9_.-]+|channel\/UC[\w-]{20,}|c\/[\w.-]+|user\/[\w.-]+)/i,
    bluesky: /bsky\.app\/profile\/([A-Za-z0-9.:-]+)/i,
  };
  const m = v.match(patterns[platform]);
  if (m) return m[1];
  if (/^https?:|\//.test(v)) return null; // some other URL
  if (platform === "youtube") return v.startsWith("@") ? v : `@${v}`;
  return v.replace(/^@/, "");
}

// ---- YouTube -----------------------------------------------------------------
const YT = "https://www.googleapis.com/youtube/v3";

async function youtubeProfile(handle) {
  const key = env("YOUTUBE_API_KEY");
  let q;
  if (handle.startsWith("channel/")) q = `id=${encodeURIComponent(handle.slice(8))}`;
  else if (handle.startsWith("user/")) q = `forUsername=${encodeURIComponent(handle.slice(5))}`;
  else q = `forHandle=${encodeURIComponent(handle.replace(/^c\//, "@"))}`;
  const ch = (await getJson(`${YT}/channels?part=snippet,statistics,contentDetails&${q}&key=${key}`)).items?.[0];
  if (!ch) return null;
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  let recent = [];
  if (uploads) {
    const pl = await getJson(`${YT}/playlistItems?part=contentDetails&maxResults=5&playlistId=${uploads}&key=${key}`);
    const ids = (pl.items || []).map((i) => i.contentDetails.videoId).join(",");
    if (ids) {
      const vids = await getJson(`${YT}/videos?part=snippet,statistics&id=${ids}&key=${key}`);
      recent = (vids.items || []).map((v) => ({
        text: v.snippet.title, url: `https://www.youtube.com/watch?v=${v.id}`, date: v.snippet.publishedAt,
        views: num(v.statistics.viewCount), likes: num(v.statistics.likeCount), comments: num(v.statistics.commentCount),
      }));
    }
  }
  return {
    platform: "YouTube", handle: ch.snippet.customUrl || handle, name: ch.snippet.title,
    url: `https://www.youtube.com/${ch.snippet.customUrl || `channel/${ch.id}`}`,
    followers: ch.statistics.hiddenSubscriberCount ? null : num(ch.statistics.subscriberCount),
    posts: num(ch.statistics.videoCount), totalViews: num(ch.statistics.viewCount), bio: clip(ch.snippet.description, 300), recent,
  };
}

async function youtubeMentions(subject, since) {
  const key = env("YOUTUBE_API_KEY");
  const r = await getJson(`${YT}/search?part=snippet&type=video&order=date&maxResults=50&q=${encodeURIComponent(`"${subject}"`)}&publishedAfter=${since.toISOString()}&key=${key}`);
  return (r.items || []).map((i) => ({
    platform: "YouTube", author: i.snippet.channelTitle, text: i.snippet.title,
    url: `https://www.youtube.com/watch?v=${i.id.videoId}`, date: i.snippet.publishedAt, engagement: {},
  }));
}

// ---- Bluesky -----------------------------------------------------------------
const BSKY_PUBLIC = "https://public.api.bsky.app/xrpc";
const bskyPostUrl = (handle, uri) => `https://bsky.app/profile/${handle}/post/${String(uri).split("/").pop()}`;
let bskySession = null;

async function bskyAuthHeaders() {
  if (!env("BLUESKY_HANDLE") || !env("BLUESKY_APP_PASSWORD")) return null;
  if (bskySession && bskySession.expires > Date.now()) return { Authorization: `Bearer ${bskySession.jwt}` };
  const s = await getJson("https://bsky.social/xrpc/com.atproto.server.createSession", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: env("BLUESKY_HANDLE"), password: env("BLUESKY_APP_PASSWORD") }),
  });
  bskySession = { jwt: s.accessJwt, expires: Date.now() + 60 * 60 * 1000 };
  return { Authorization: `Bearer ${s.accessJwt}` };
}

async function blueskyProfile(handle) {
  const p = await getJson(`${BSKY_PUBLIC}/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`);
  const feed = await getJson(`${BSKY_PUBLIC}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=5&filter=posts_no_replies`).catch(() => ({ feed: [] }));
  return {
    platform: "Bluesky", handle: p.handle, name: p.displayName || p.handle, url: `https://bsky.app/profile/${p.handle}`,
    followers: num(p.followersCount), following: num(p.followsCount), posts: num(p.postsCount), bio: clip(p.description, 300),
    recent: (feed.feed || []).map(({ post }) => ({
      text: clip(post.record?.text), url: bskyPostUrl(post.author.handle, post.uri), date: post.record?.createdAt,
      likes: num(post.likeCount), reposts: num(post.repostCount), comments: num(post.replyCount),
    })),
  };
}

async function blueskyMentions(subject, since) {
  const auth = await bskyAuthHeaders();
  const base = auth ? "https://bsky.social/xrpc" : BSKY_PUBLIC;
  const r = await getJson(`${base}/app.bsky.feed.searchPosts?q=${encodeURIComponent(`"${subject}"`)}&since=${since.toISOString()}&limit=100&sort=latest`, { headers: auth || {} });
  return (r.posts || []).map((post) => ({
    platform: "Bluesky", author: `@${post.author.handle}`, text: clip(post.record?.text), url: bskyPostUrl(post.author.handle, post.uri),
    date: post.record?.createdAt, engagement: { likes: num(post.likeCount), reposts: num(post.repostCount), comments: num(post.replyCount) },
  }));
}

// ---- Instagram (Business Discovery) ---------------------------------------------
async function instagramProfile(username) {
  const fields = `business_discovery.username(${username}){username,name,biography,followers_count,follows_count,media_count,website,media.limit(6){caption,like_count,comments_count,timestamp,permalink}}`;
  const r = await getJson(`${GRAPH()}/${env("IG_BUSINESS_ACCOUNT_ID")}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(env("META_ACCESS_TOKEN"))}`);
  const b = r.business_discovery;
  if (!b) return null;
  return {
    platform: "Instagram", handle: b.username, name: b.name || b.username, url: `https://www.instagram.com/${b.username}/`,
    followers: num(b.followers_count), following: num(b.follows_count), posts: num(b.media_count), bio: clip(b.biography, 300), website: b.website || null,
    recent: (b.media?.data || []).map((m) => ({ text: clip(m.caption), url: m.permalink, date: m.timestamp, likes: num(m.like_count), comments: num(m.comments_count) })),
  };
}

// ---- X -------------------------------------------------------------------------
const XAPI = "https://api.x.com/2";
const xHeaders = () => ({ Authorization: `Bearer ${env("X_BEARER_TOKEN")}` });

async function xProfile(username) {
  const u = (await getJson(`${XAPI}/users/by/username/${encodeURIComponent(username)}?user.fields=public_metrics,description,verified`, { headers: xHeaders() })).data;
  if (!u) return null;
  const t = await getJson(`${XAPI}/users/${u.id}/tweets?max_results=5&exclude=retweets,replies&tweet.fields=created_at,public_metrics`, { headers: xHeaders() }).catch(() => ({ data: [] }));
  return {
    platform: "X", handle: `@${u.username}`, name: u.name, url: `https://x.com/${u.username}`, verified: Boolean(u.verified),
    followers: num(u.public_metrics?.followers_count), following: num(u.public_metrics?.following_count), posts: num(u.public_metrics?.tweet_count), bio: clip(u.description, 300),
    recent: (t.data || []).map((p) => ({
      text: clip(p.text), url: `https://x.com/${u.username}/status/${p.id}`, date: p.created_at,
      likes: num(p.public_metrics?.like_count), reposts: num(p.public_metrics?.retweet_count), comments: num(p.public_metrics?.reply_count), views: num(p.public_metrics?.impression_count),
    })),
  };
}

async function xMentions(subject, since) {
  // Recent search only reaches back 7 days.
  const start = new Date(Math.max(since.getTime(), Date.now() - 7 * 864e5 + 60_000)).toISOString();
  const r = await getJson(`${XAPI}/tweets/search/recent?query=${encodeURIComponent(`"${subject}" -is:retweet`)}&max_results=100&start_time=${start}&tweet.fields=created_at,public_metrics,author_id&expansions=author_id&user.fields=username`, { headers: xHeaders() });
  const users = new Map((r.includes?.users || []).map((u) => [u.id, u.username]));
  return (r.data || []).map((p) => {
    const user = users.get(p.author_id) || "i";
    return {
      platform: "X", author: `@${user}`, text: clip(p.text), url: `https://x.com/${user}/status/${p.id}`, date: p.created_at,
      engagement: { likes: num(p.public_metrics?.like_count), reposts: num(p.public_metrics?.retweet_count), comments: num(p.public_metrics?.reply_count), views: num(p.public_metrics?.impression_count) },
    };
  });
}

// ---- Reddit ----------------------------------------------------------------------
let redditToken = null;
async function redditHeaders() {
  if (redditToken && redditToken.expires > Date.now()) return { Authorization: `Bearer ${redditToken.value}` };
  const basic = Buffer.from(`${env("REDDIT_CLIENT_ID")}:${env("REDDIT_CLIENT_SECRET")}`).toString("base64");
  const t = await getJson("https://www.reddit.com/api/v1/access_token", {
    method: "POST", headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials",
  });
  redditToken = { value: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
  return { Authorization: `Bearer ${t.access_token}` };
}

async function redditMentions(subject, since) {
  const hours = (Date.now() - since.getTime()) / 3600e3;
  const t = hours <= 1 ? "hour" : hours <= 24 ? "day" : hours <= 168 ? "week" : hours <= 744 ? "month" : "year";
  const r = await getJson(`https://oauth.reddit.com/search?q=${encodeURIComponent(`"${subject}"`)}&sort=new&t=${t}&limit=100&type=link&raw_json=1`, { headers: await redditHeaders() });
  return (r.data?.children || []).map(({ data: d }) => ({
    platform: "Reddit", author: `r/${d.subreddit}`, text: clip(d.title), url: `https://www.reddit.com${d.permalink}`,
    date: new Date(d.created_utc * 1000).toISOString(), engagement: { likes: num(d.score), comments: num(d.num_comments) },
  })).filter((m) => Date.parse(m.date) >= since.getTime());
}

// ---- Public entry points ----------------------------------------------------------

/** Live stats + latest posts for the accounts in `socials` ({ youtube, x, instagram, bluesky }). */
export async function socialProfiles(socials = {}) {
  const c = connectors();
  const jobs = [];
  const add = (platform, enabled, fn) => {
    const h = handleFrom(platform, socials[platform]);
    if (h && enabled) jobs.push(fn(h).then((v) => v, (e) => ({ platform, error: e.message })));
  };
  add("youtube", c.youtube, youtubeProfile);
  add("bluesky", c.bluesky, blueskyProfile);
  add("instagram", c.instagram, instagramProfile);
  add("x", c.x, xProfile);
  const results = (await Promise.all(jobs)).filter(Boolean);
  return { accounts: results.filter((r) => !r.error), errors: results.filter((r) => r.error) };
}

/** Posts/videos mentioning `subject` across connected platforms since `hours` ago. */
export async function socialMentions(subject, hours = 24) {
  const c = connectors();
  const since = new Date(Date.now() - hours * 3600e3);
  const sources = [
    ["X", c.x, xMentions],
    ["Reddit", c.reddit, redditMentions],
    ["YouTube", c.youtube, youtubeMentions],
    ["Bluesky", c.bluesky, blueskyMentions],
  ].filter(([, on]) => on);
  const settled = await Promise.all(sources.map(([name, , fn]) => fn(subject, since).then((items) => ({ name, items }), (e) => ({ name, error: e.message }))));
  const mentions = settled.flatMap((s) => s.items || []).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return {
    total: mentions.length,
    byPlatform: Object.fromEntries(settled.map((s) => [s.name, s.error ? null : s.items.length])),
    errors: settled.filter((s) => s.error).map((s) => ({ platform: s.name, error: s.error })),
    mentions: mentions.map((m, i) => ({ id: `s${i + 1}`, ...m })),
  };
}
