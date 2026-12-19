import { DEFAULT_APPROVED_YOUTUBE_VIDEOS, MAX_APPROVED_YOUTUBE_VIDEOS, parseApprovedVideo } from "./youtube.js";

export const STORAGE_KEY = "settings";
export const CATEGORY_DOMAINS = Object.freeze({
  linkedin: ["linkedin.com"],
  youtube: ["youtube.com", "youtu.be"],
});
export const CATEGORY_KEYS = Object.freeze(["linkedin", "youtube", "media", "shopping", "reviews"]);
export const EDITABLE_CATEGORIES = Object.freeze(["media", "shopping", "reviews"]);
export const TEMPORARY_CATEGORIES = Object.freeze(["linkedin", "youtube"]);
export const DEFAULT_REMINDER = "Close this site and return to your task.";
const LEGACY_DEFAULT_REMINDER = "Take a breath. Close this distraction and get back to your work.";
const SETTINGS_VERSION = 10;
export const MAX_DOMAINS_PER_CATEGORY = 250;
const ORIGINAL_MEDIA_DOMAINS = [
  "apnews.com", "axios.com", "bbc.co.uk", "bbc.com", "bloomberg.com",
  "businessinsider.com", "cbsnews.com", "cnbc.com", "cnn.com", "foxnews.com",
  "nbcnews.com", "news.google.com", "news.yahoo.com", "npr.org", "nytimes.com",
  "politico.com", "reuters.com", "theguardian.com", "washingtonpost.com", "wsj.com",
];
const MEDIA_ADDITIONS_V3 = [
  "abc.net.au", "abcnews.go.com", "aajtak.in", "abplive.com", "aljazeera.com",
  "amarujala.com", "arstechnica.com", "barrons.com", "bhaskar.com",
  "business-standard.com", "cbc.ca", "channelnewsasia.com", "ctvnews.ca",
  "dailymail.co.uk", "deccanchronicle.com", "deccanherald.com", "dnaindia.com",
  "dw.com", "eenadu.net", "engadget.com", "euronews.com", "express.co.uk",
  "finance.yahoo.com", "financialexpress.com", "firstpost.com", "foxbusiness.com",
  "france24.com", "ft.com", "gizmodo.com", "globalnews.ca", "hindustantimes.com",
  "huffpost.com", "independent.co.uk", "india.com", "indiatimes.com", "indiatoday.in",
  "indianexpress.com", "inshorts.com", "livemint.com", "manoramaonline.com",
  "marketwatch.com", "mathrubhumi.com", "mirror.co.uk", "moneycontrol.com", "msn.com",
  "ndtv.com", "newindianexpress.com", "news.com.au", "news18.com", "news9live.com",
  "newsweek.com", "nypost.com", "onmanorama.com", "outlookindia.com",
  "republicworld.com", "sakshi.com", "scmp.com", "scroll.in", "skynews.com",
  "news.sky.com", "smh.com.au", "straitstimes.com", "techcrunch.com",
  "telegraph.co.uk", "telegraphindia.com", "theage.com.au", "theatlantic.com",
  "theaustralian.com.au", "thedailybeast.com", "economist.com", "theglobeandmail.com",
  "thehindu.com", "theprint.in", "thequint.com", "thestar.com", "thesun.co.uk",
  "theverge.com", "thewire.in", "time.com", "timesnownews.com", "usatoday.com",
  "vox.com", "wired.com", "zdnet.com",
];
const MEDIA_ADDITIONS_V4 = [
  "anandabazar.com", "asianetnews.com", "bollywoodhungama.com", "bollywoodlife.com",
  "bostonglobe.com", "chicagotribune.com", "dailythanthi.com", "dinamalar.com",
  "divyabhaskar.co.in", "esakal.com", "filmfare.com", "filmibeat.com",
  "gujaratsamachar.com", "jagran.com", "koimoi.com", "latimes.com",
  "livehindustan.com", "lokmat.com", "loksatta.com", "patrika.com", "pinkvilla.com",
  "prabhatkhabar.com", "punjabkesari.in", "sandesh.com", "seattletimes.com",
  "sfchronicle.com", "sfgate.com", "thehill.com", "thenewsminute.com",
  "tv9hindi.com", "tv9kannada.com", "tv9marathi.com", "tv9telugu.com",
  "usnews.com", "vikatan.com",
];
const MEDIA_ADDITIONS_V5 = [
  "automobilwoche.de", "siliconangle.com", "theinformation.com", "venturebeat.com",
];
export const DEFAULT_MEDIA_DOMAINS = Object.freeze([
  ...ORIGINAL_MEDIA_DOMAINS, ...MEDIA_ADDITIONS_V3, ...MEDIA_ADDITIONS_V4, ...MEDIA_ADDITIONS_V5,
].sort());
export const DEFAULT_REVIEWS_DOMAINS = Object.freeze([
  "opentable.ca", "opentable.co.uk", "opentable.com", "theinfatuation.com",
  "tripadvisor.ca", "tripadvisor.co.uk", "tripadvisor.com", "tripadvisor.in",
  "yelp.ca", "yelp.co.uk", "yelp.com", "zomato.com",
]);
export const DEFAULT_SHOPPING_DOMAINS = Object.freeze([
  "a.co", "aliexpress.com", "amazon.ae", "amazon.ca", "amazon.co.jp", "amazon.co.uk",
  "amazon.com", "amazon.com.au", "amazon.com.br", "amazon.com.mx", "amazon.de",
  "amazon.es", "amazon.fr", "amazon.in", "amazon.it", "amazon.nl", "amzn.to",
  "bestbuy.com", "bestbuy.ca", "costco.com", "costco.ca", "ebay.com", "ebay.co.uk",
  "ebay.ca", "ebay.com.au", "ebay.de", "etsy.com", "flipkart.com", "target.com",
  "temu.com", "walmart.com", "walmart.ca",
].sort());

// Shopping rules must not block AWS work consoles or developer documentation.
export function excludedSubdomains(domain) {
  return domain === "amazon.com" ? ["aws.amazon.com", "developer.amazon.com"] : [];
}

export function defaults() {
  return {
    version: SETTINGS_VERSION,
    focus: "",
    reminder: DEFAULT_REMINDER,
    categories: { linkedin: true, youtube: true, media: true, shopping: true, reviews: true },
    linkedinAllowedUntil: 0,
    youtubeAllowedUntil: 0,
    mediaAllowedUntil: {},
    youtubeMode: "work",
    youtubeScope: "openai",
    youtubeApprovedVideos: [...DEFAULT_APPROVED_YOUTUBE_VIDEOS],
    mediaDomains: [...DEFAULT_MEDIA_DOMAINS],
    shoppingDomains: [...DEFAULT_SHOPPING_DOMAINS],
    reviewsDomains: [...DEFAULT_REVIEWS_DOMAINS],
  };
}

export function addRecommendedMediaSites(domains) {
  const combined = [...new Set([...domains, ...DEFAULT_MEDIA_DOMAINS])].sort();
  if (combined.length > MAX_DOMAINS_PER_CATEGORY) {
    throw new Error(`Adding the recommended sites would exceed the ${MAX_DOMAINS_PER_CATEGORY}-site limit. Remove some sites first.`);
  }
  return combined;
}

export function parseDomain(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Enter a website, such as bbc.com.");
  let url;
  try {
    const input = value.trim();
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new Error("Enter a valid website, such as bbc.com.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS website without a username or password.");
  }
  const domain = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const labels = domain.split(".");
  if (domain.length > 253 || labels.length < 2 || /^\d+$/.test(labels.at(-1)) ||
      labels.some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) {
    throw new Error("Use a full website domain, such as bbc.com, rather than an IP address or local name.");
  }
  return domain;
}

export function isSubdomainOf(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

export function parseCustomDomain(value) {
  const domain = parseDomain(value);
  if (Object.values(CATEGORY_DOMAINS).flat().some((builtIn) => isSubdomainOf(domain, builtIn))) {
    throw new Error("LinkedIn and YouTube already have their own controls.");
  }
  return domain;
}

export const parseMediaDomain = parseCustomDomain;

function readMediaAllowances(input, domains, strict = false) {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > MAX_DOMAINS_PER_CATEGORY) {
    if (strict) throw new Error("Choose valid news sites and end times for temporary access.");
    return {};
  }
  return Object.fromEntries(Object.entries(input).filter(([domain, until]) => {
    const valid = domains.includes(domain) && Number.isSafeInteger(until) && until > 0 && until <= 8640000000000000;
    if (!valid && strict) throw new Error("Temporary news access must use a site on your media list and a valid end time.");
    return valid;
  }));
}

// The link is used only to open the page. Persist the publisher domain, never its article URL.
export function parseNewsLink(value, mediaDomains) {
  if (typeof value !== "string" || !value.trim() || value.length > 4096) {
    throw new Error("Paste an article link or news website, such as siliconangle.com.");
  }
  const input = value.trim();
  const host = parseCustomDomain(input);
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  // Choose the publisher's broadest listed domain so an overlapping parent rule
  // cannot silently block a grant for one of its subdomains.
  const domain = [...mediaDomains].sort((a, b) => a.length - b.length)
    .find((entry) => isSubdomainOf(host, entry));
  if (!domain) throw new Error("This website is not on your News & media blocklist.");
  return { domain, url: url.href };
}

export function validateSettings(input) {
  if (!input || typeof input !== "object") throw new Error("Settings are missing.");
  if (typeof input.focus !== "string" || input.focus.trim().length > 160) {
    throw new Error("Keep your current task to 160 characters or fewer.");
  }
  if (typeof input.reminder !== "string" || input.reminder.trim().length > 240) {
    throw new Error("Keep your reminder to 240 characters or fewer.");
  }
  if (CATEGORY_KEYS.some((key) => typeof input.categories?.[key] !== "boolean")) {
    throw new Error("Choose whether each category should be blocked.");
  }
  for (const key of TEMPORARY_CATEGORIES) {
    const until = input[`${key}AllowedUntil`] ?? 0;
    if (!Number.isSafeInteger(until) || until < 0 || until > 8640000000000000) {
      throw new Error(`Choose a valid end time for temporary ${key === "youtube" ? "YouTube" : "LinkedIn"} access.`);
    }
  }
  for (const key of EDITABLE_CATEGORIES) {
    if (!Array.isArray(input[`${key}Domains`]) || input[`${key}Domains`].length > MAX_DOMAINS_PER_CATEGORY) {
      throw new Error(`You can add up to ${MAX_DOMAINS_PER_CATEGORY} ${key} sites.`);
    }
  }
  if (!["work", "block"].includes(input.youtubeMode ?? "work")) throw new Error("Choose a YouTube blocking mode.");
  if (!["openai", "developer"].includes(input.youtubeScope ?? "openai")) throw new Error("Choose which YouTube videos to allow.");
  const approvedVideos = input.youtubeApprovedVideos ?? DEFAULT_APPROVED_YOUTUBE_VIDEOS;
  if (!Array.isArray(approvedVideos) || approvedVideos.length > MAX_APPROVED_YOUTUBE_VIDEOS) {
    throw new Error(`You can approve up to ${MAX_APPROVED_YOUTUBE_VIDEOS} YouTube videos.`);
  }
  return {
    version: SETTINGS_VERSION,
    focus: input.focus.trim(),
    reminder: input.reminder.trim() || DEFAULT_REMINDER,
    categories: Object.fromEntries(CATEGORY_KEYS.map((key) => [key, input.categories[key]])),
    ...Object.fromEntries(TEMPORARY_CATEGORIES.map((key) =>
      [`${key}AllowedUntil`, input.categories[key] ? input[`${key}AllowedUntil`] ?? 0 : 0])),
    mediaAllowedUntil: input.categories.media
      ? readMediaAllowances(input.mediaAllowedUntil, input.mediaDomains.map(parseCustomDomain), true) : {},
    youtubeMode: input.youtubeMode ?? "work",
    youtubeScope: input.youtubeScope ?? "openai",
    youtubeApprovedVideos: [...new Set(approvedVideos.map(parseApprovedVideo))],
    ...Object.fromEntries(EDITABLE_CATEGORIES.map((key) => [`${key}Domains`, [...new Set(input[`${key}Domains`].map(parseCustomDomain))].sort()])),
  };
}

// Recover individual malformed fields without erasing valid saved preferences.
export function readSettings(stored) {
  const result = defaults();
  if (!stored || typeof stored !== "object") return result;
  for (const [key, limit] of [["focus", 160], ["reminder", 240]]) {
    if (typeof stored[key] === "string") result[key] = stored[key].trim().slice(0, limit);
  }
  result.reminder ||= DEFAULT_REMINDER;
  // Replace the previous bundled default once; retain custom reminder text.
  if ((stored.version ?? 1) < 2 && result.reminder === LEGACY_DEFAULT_REMINDER) {
    result.reminder = DEFAULT_REMINDER;
  }
  for (const key of Object.keys(result.categories)) {
    if (typeof stored.categories?.[key] === "boolean") result.categories[key] = stored.categories[key];
  }
  for (const key of TEMPORARY_CATEGORIES) {
    const until = stored[`${key}AllowedUntil`];
    if (result.categories[key] && Number.isSafeInteger(until) && until > 0 && until <= 8640000000000000) {
      result[`${key}AllowedUntil`] = until;
    }
  }
  if (["work", "block"].includes(stored.youtubeMode)) result.youtubeMode = stored.youtubeMode;
  if (["openai", "developer"].includes(stored.youtubeScope)) result.youtubeScope = stored.youtubeScope;
  if (Array.isArray(stored.youtubeApprovedVideos)) {
    result.youtubeApprovedVideos = [...new Set(stored.youtubeApprovedVideos.slice(0, MAX_APPROVED_YOUTUBE_VIDEOS).flatMap((value) => {
      try { return [parseApprovedVideo(value)]; } catch { return []; }
    }))];
  }
  for (const key of EDITABLE_CATEGORIES) {
    const field = `${key}Domains`;
    if (Array.isArray(stored[field])) {
      result[field] = [...new Set(stored[field].slice(0, MAX_DOMAINS_PER_CATEGORY).flatMap((value) => {
        try { return [parseCustomDomain(value)]; } catch { return []; }
      }))].sort();
    }
  }
  if (result.categories.media) result.mediaAllowedUntil = readMediaAllowances(stored.mediaAllowedUntil, result.mediaDomains);
  for (const [version, additions] of [[3, MEDIA_ADDITIONS_V3], [4, MEDIA_ADDITIONS_V4], [5, MEDIA_ADDITIONS_V5]]) {
    if ((stored.version ?? 1) < version) {
      // Add each release's coverage once. Keep saved sites first when the list
      // is full, and never restore removals from a previously installed release.
      result.mediaDomains = [...new Set([...result.mediaDomains, ...additions])]
        .slice(0, MAX_DOMAINS_PER_CATEGORY).sort();
    }
  }
  // Repair the original, uncustomized 20-site list if an earlier installation
  // marked it as migrated without adding the expanded coverage. Do this once;
  // customized lists and removals made after this repair remain untouched.
  if ((stored.version ?? 1) < 6 && result.mediaDomains.length === ORIGINAL_MEDIA_DOMAINS.length &&
      ORIGINAL_MEDIA_DOMAINS.every((domain) => result.mediaDomains.includes(domain))) {
    result.mediaDomains = addRecommendedMediaSites(result.mediaDomains);
  }
  return result;
}

export function nextLocalMidnight(now = Date.now()) {
  const date = new Date(now);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

export function linkedInAllowedToday(settings, now = Date.now()) {
  return temporarilyAllowed(settings, "linkedin", now);
}

export function temporarilyAllowed(settings, category, now = Date.now()) {
  return TEMPORARY_CATEGORIES.includes(category) && settings.categories[category] &&
    Number.isSafeInteger(settings[`${category}AllowedUntil`]) && settings[`${category}AllowedUntil`] > now;
}

export function nextTemporaryExpiry(settings, now = Date.now()) {
  const expiries = TEMPORARY_CATEGORIES.filter((key) => temporarilyAllowed(settings, key, now))
    .map((key) => settings[`${key}AllowedUntil`]);
  expiries.push(...activeMediaAllowances(settings, now).map(([, until]) => until));
  return expiries.length ? Math.min(...expiries) : 0;
}

export function activeMediaAllowances(settings, now = Date.now()) {
  if (!settings.categories.media) return [];
  return Object.entries(readMediaAllowances(settings.mediaAllowedUntil, settings.mediaDomains))
    .filter(([, until]) => until > now).sort(([a], [b]) => a.localeCompare(b));
}

export function blockedDomains(settings, now = Date.now()) {
  const allowedMedia = activeMediaAllowances(settings, now).map(([domain]) => domain);
  return [...new Set(CATEGORY_KEYS.flatMap((key) =>
    settings.categories[key] && !temporarilyAllowed(settings, key, now)
      ? key === "media" ? settings.mediaDomains.filter((domain) => !allowedMedia.some((allowed) => isSubdomainOf(domain, allowed)))
        : CATEGORY_DOMAINS[key] ?? settings[`${key}Domains`] : []))].sort();
}

export function matchBlockedDomain(value, domains) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    // Prefer the most specific site if a user adds overlapping domains.
    return [...domains].sort((a, b) => b.length - a.length).find((domain) =>
      isSubdomainOf(host, domain) && !excludedSubdomains(domain).some((excluded) => isSubdomainOf(host, excluded))) ?? null;
  } catch { return null; }
}

export function originPattern(domain) { return `*://*.${domain}/*`; }

export function siteName(domain) {
  return ({ "linkedin.com": "LinkedIn", "youtube.com": "YouTube", "youtu.be": "YouTube",
    "cnn.com": "CNN", "nytimes.com": "The New York Times", "wsj.com": "The Wall Street Journal",
    "indiatimes.com": "Times of India / IndiaTimes", "ndtv.com": "NDTV", "hindustantimes.com": "Hindustan Times",
    "amazon.com": "Amazon", "amazon.in": "Amazon India", "ebay.com": "eBay", "flipkart.com": "Flipkart",
    "walmart.com": "Walmart", "target.com": "Target", "costco.com": "Costco", "bestbuy.com": "Best Buy",
    "etsy.com": "Etsy", "temu.com": "Temu", "aliexpress.com": "AliExpress",
    "automobilwoche.de": "Automobilwoche", "siliconangle.com": "SiliconANGLE",
    "theinformation.com": "The Information", "venturebeat.com": "VentureBeat", "techcrunch.com": "TechCrunch",
    "yelp.com": "Yelp", "yelp.ca": "Yelp", "yelp.co.uk": "Yelp",
    "tripadvisor.com": "Tripadvisor", "tripadvisor.ca": "Tripadvisor",
    "tripadvisor.co.uk": "Tripadvisor", "tripadvisor.in": "Tripadvisor",
    "opentable.com": "OpenTable", "opentable.ca": "OpenTable", "opentable.co.uk": "OpenTable",
    "zomato.com": "Zomato", "theinfatuation.com": "The Infatuation" })[domain] || domain;
}
