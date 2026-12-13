// Generates a deterministic, FICTIONAL sample dataset of PR & marketing-relevant people.
// Replace data/people.json with your licensed / first-party data in production.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "data", "people.json");
const COUNT = Number(process.argv[2] || 320);

// Small seeded PRNG so the dataset is reproducible.
let seed = 20261213;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const pickN = (arr, n) => {
  const copy = [...arr];
  const out = [];
  while (out.length < n && copy.length) out.push(copy.splice(Math.floor(rand() * copy.length), 1)[0]);
  return out;
};
const int = (min, max) => Math.floor(min + rand() * (max - min + 1));

const FIRST = ["Ava","Liam","Maya","Noah","Zara","Ethan","Priya","Lucas","Amara","Mateo","Chloe","Kai","Sofia","Omar","Hana","Leo","Isla","Diego","Nia","Felix","Yuki","Aaron","Leila","Marcus","Elena","Jonah","Ines","Theo","Grace","Rafael","Mina","Caleb","Freya","Andre","Selin","Owen","Talia","Victor","Esme","Jamal","Clara","Arjun","Nora","Hugo","Ayesha","Ben","Lucia","Samir","Ruby","Tomas","Imani","Daniel","Mei","Gabriel","Alina","Kofi","Jade","Rohan","Paloma","Erik"];
const LAST = ["Okafor","Lindqvist","Moreno","Chen","Haddad","Whitfield","Kapoor","Brennan","Nakamura","Silva","Adeyemi","Fischer","Rossi","Kowalski","Dubois","Park","Mensah","O'Connell","Iyer","Vasquez","Novak","Sato","Hughes","Abebe","Laurent","Petrov","Reyes","Grant","Hoffmann","Castillo","Osei","Bianchi","Tanaka","Murphy","Khan","Larsen","Ferreira","Ward","Mbeki","Costa","Yilmaz","Bauer","Quinn","Alvarez","Sharma","Delgado","Kim","Fontaine","Ncube","Barros"];

const LOCATIONS = [
  ["New York","US"],["Los Angeles","US"],["San Francisco","US"],["Chicago","US"],["Austin","US"],["Miami","US"],["Seattle","US"],["Boston","US"],["Washington DC","US"],
  ["London","GB"],["Manchester","GB"],["Toronto","CA"],["Vancouver","CA"],["Sydney","AU"],["Melbourne","AU"],["Berlin","DE"],["Paris","FR"],["Amsterdam","NL"],
  ["Dublin","IE"],["Singapore","SG"],["Dubai","AE"],["Mumbai","IN"],["Bangalore","IN"],["Lagos","NG"],["Nairobi","KE"],["Cape Town","ZA"],["São Paulo","BR"],["Mexico City","MX"],["Tokyo","JP"],["Stockholm","SE"],
];

const TOPICS = ["artificial intelligence","consumer tech","startups","venture capital","fintech","crypto","climate","sustainability","healthcare","biotech","wellness","beauty","fashion","luxury","retail","e-commerce","food & beverage","travel","hospitality","sports","gaming","entertainment","music","film & TV","media industry","advertising","marketing","brand strategy","public relations","crisis communications","politics","policy & regulation","cybersecurity","enterprise software","SaaS","automotive","electric vehicles","real estate","personal finance","leadership","future of work","HR & culture","diversity & inclusion","education","parenting","lifestyle","home & design","b2b marketing","social media","creator economy"];

const OUTLETS = {
  journalist: ["The Daily Ledger","Metro Business Review","Signal & Noise","Northwind Times","The Capital Post","Brightline News","Global Market Wire","The Morning Brief","Urban Pulse Magazine","Techline Weekly","Harbor Herald","The Consumer Desk","Ecoforward","Health Horizons","Style Quarterly","Sideline Sports Daily","The Policy Room","Venture Dispatch"],
  podcaster: ["The Growth Loop","Founders Unfiltered","Brand Builders Pod","Tech After Dark","Mindful Money","The Culture Shift","Marketing Over Coffee Break","Deep Signal","Off the Record Pod","The Creative Stack"],
  influencer: ["Independent creator"],
  creator: ["Independent creator"],
  executive: ["Lumora Labs","Brightpath Health","Vantage Retail Group","Nimbus Financial","Arcadia Foods","Helix Mobility","Kestrel Media","Orbital Software","Solstice Beauty","Tidewater Hotels","Fernwood Apparel","Quanta Energy","Parallel Ventures","Mosaic Learning"],
  analyst: ["Meridian Research","Clearview Analytics","Atlas Insight Partners","Forefront Intelligence","Keystone Advisory"],
  spokesperson: ["Lumora Labs","Brightpath Health","Vantage Retail Group","Nimbus Financial","Helix Mobility","Quanta Energy","Civic Futures Institute","Open Harbor Foundation"],
};

const TITLES = {
  journalist: ["Senior Reporter","Staff Writer","Editor-at-Large","Features Editor","Tech Correspondent","Business Editor","Columnist","News Editor","Investigative Reporter","Contributing Editor"],
  podcaster: ["Host","Co-host & Producer","Host & Executive Producer"],
  influencer: ["Content Creator","Lifestyle Influencer","Tech Reviewer","Fashion Influencer","Fitness Creator","Food Creator","Travel Creator"],
  creator: ["YouTuber","Newsletter Author","TikTok Creator","Substack Writer","Streamer"],
  executive: ["Chief Executive Officer","Chief Marketing Officer","Chief Communications Officer","VP of Brand","Founder","Head of Partnerships","Chief Technology Officer"],
  analyst: ["Principal Analyst","Research Director","Senior Industry Analyst","VP of Research"],
  spokesperson: ["Head of Communications","Press Secretary","Director of Public Affairs","Media Relations Lead"],
};

const TYPE_WEIGHTS = [["journalist",34],["influencer",16],["creator",12],["podcaster",10],["executive",14],["analyst",7],["spokesperson",7]];
const weightedType = () => {
  let r = rand() * TYPE_WEIGHTS.reduce((s, [, w]) => s + w, 0);
  for (const [t, w] of TYPE_WEIGHTS) if ((r -= w) < 0) return t;
  return "journalist";
};

const PITCH = ["Prefers short email pitches with data","Responds best to exclusives","No phone pitches","Open to product samples","Looks for founder stories","Wants embargoed news 48h ahead","Prefers DMs on LinkedIn","Interested in original research & surveys","Paid partnerships only","Open to podcast guest pitches","Prefers early-morning emails","Values diverse expert sources"];
const LANGS = { US:["English","Spanish"], GB:["English"], CA:["English","French"], AU:["English"], DE:["German","English"], FR:["French","English"], NL:["Dutch","English"], IE:["English"], SG:["English","Mandarin"], AE:["Arabic","English"], IN:["English","Hindi"], NG:["English"], KE:["English","Swahili"], ZA:["English","Afrikaans"], BR:["Portuguese"], MX:["Spanish"], JP:["Japanese","English"], SE:["Swedish","English"] };

const HEADLINES = [
  (t) => `How ${t} is reshaping the next decade`,
  (t) => `Inside the ${t} boom: winners, losers and what's next`,
  (t) => `Five ${t} trends brands can't ignore this year`,
  (t) => `Why consumers are rethinking ${t}`,
  (t) => `The quiet ${t} story nobody is talking about`,
  (t) => `${t[0].toUpperCase() + t.slice(1)}: a reality check`,
  (t) => `What the latest ${t} data really tells us`,
];

const slugify = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const isoDaysAgo = (d) => new Date(Date.UTC(2026, 11, 13) - d * 86400000).toISOString().slice(0, 10);

const people = [];
const used = new Set();
for (let i = 0; i < COUNT; i++) {
  let first, last, name;
  do { first = pick(FIRST); last = pick(LAST); name = `${first} ${last}`; } while (used.has(name));
  used.add(name);

  const type = weightedType();
  const [city, country] = pick(LOCATIONS);
  const topics = pickN(TOPICS, int(2, 4));
  const organization = pick(OUTLETS[type]);
  const title = pick(TITLES[type]);
  const handle = slugify(`${first}${last}`).replace(/-/g, "");

  const socialHeavy = ["influencer","creator","podcaster"].includes(type);
  const followers = socialHeavy ? int(15_000, 4_500_000) : type === "executive" ? int(2_000, 400_000) : int(1_500, 650_000);
  const engagementRate = Math.round((socialHeavy ? 1.5 + rand() * 7 : 0.4 + rand() * 3) * 10) / 10;
  const influenceScore = Math.min(99, Math.round(Math.log10(followers) * 12 + engagementRate * 2 + rand() * 18));

  const roleBlurb = {
    journalist: `covers ${topics.slice(0, 2).join(" and ")} for ${organization}`,
    podcaster: `hosts ${organization}, a show about ${topics[0]} and ${topics[1]}`,
    influencer: `creates content about ${topics.slice(0, 2).join(" and ")} for an engaged audience`,
    creator: `publishes long-form content on ${topics.slice(0, 2).join(" and ")}`,
    executive: `leads ${organization} and speaks often on ${topics[0]}`,
    analyst: `researches ${topics.slice(0, 2).join(" and ")} at ${organization}`,
    spokesperson: `manages media relations for ${organization}, focused on ${topics[0]}`,
  }[type];

  people.push({
    id: `pw_${(i + 1).toString().padStart(5, "0")}`,
    name,
    slug: slugify(name),
    type,
    title,
    organization,
    topics,
    location: { city, country },
    languages: LANGS[country] || ["English"],
    bio: `${name} is ${/^[AEIOU]/.test(city) ? "an" : "a"} ${city}-based ${title.toLowerCase()} who ${roleBlurb}. Known for ${pick(["sharp analysis","candid interviews","data-driven stories","a loyal community","trend-spotting","thoughtful long reads","fast-moving news coverage","authentic brand collaborations"])}.`,
    socials: {
      x: rand() > 0.15 ? `@${handle}` : null,
      linkedin: `linkedin.com/in/${slugify(name)}`,
      instagram: socialHeavy || rand() > 0.6 ? `@${handle}` : null,
      tiktok: socialHeavy && rand() > 0.4 ? `@${handle}` : null,
      youtube: type === "creator" || (socialHeavy && rand() > 0.7) ? `youtube.com/@${handle}` : null,
    },
    audience: { followers, engagementRate, influenceScore },
    contact: {
      email: `${slugify(first)}.${slugify(last)}@example.com`,
      preferredChannel: pick(["email","email","linkedin","x","agent"]),
      pitchPreferences: pickN(PITCH, 2),
    },
    recentActivity: Array.from({ length: 3 }, (_, k) => {
      const t = topics[k % topics.length];
      return { headline: pick(HEADLINES)(t), outlet: organization, date: isoDaysAgo(int(1, 90) + k * 10) };
    }).sort((a, b) => b.date.localeCompare(a.date)),
    updatedAt: isoDaysAgo(int(0, 30)),
  });
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(people, null, 2));
console.log(`Wrote ${people.length} fictional people to ${path.relative(process.cwd(), OUT)}`);
