import test from "node:test";
import assert from "node:assert/strict";
import { defaults, blockedDomains, matchBlockedDomain, parseDomain, parseMediaDomain, readSettings, validateSettings, addRecommendedMediaSites, MAX_DOMAINS_PER_CATEGORY, nextLocalMidnight } from "../extension/lib/settings.js";
import { originalMediaList } from "./fixtures/original-media-list.js";

test("an original 20-site list mistakenly marked current is repaired once", () => {
  const stored = { ...defaults(), version: 5, mediaDomains: [...originalMediaList],
    focus: "Finish the proposal", reminder: "Return to the proposal.",
    categories: { linkedin: false, youtube: true, media: true, shopping: false, reviews: true },
    shoppingDomains: ["local-shop.example.org"], reviewsDomains: ["yelp.com"] };
  const upgraded = readSettings(stored);
  assert.deepEqual(upgraded, { ...stored, version: defaults().version, mediaDomains: defaults().mediaDomains });
  assert.equal(matchBlockedDomain("https://techcrunch.com/", blockedDomains(upgraded)), "techcrunch.com");
  // A later deliberate return to the small list must not trigger the repair again.
  upgraded.mediaDomains = [...originalMediaList].sort();
  assert.deepEqual(readSettings(upgraded), upgraded);
});

test("the 20-site repair does not reset customized lists", () => {
  for (const mediaDomains of [[], ["cnn.com"], [...originalMediaList.slice(1), "custom.example.org"]]) {
    const saved = { ...defaults(), version: 5, mediaDomains };
    assert.deepEqual(readSettings(saved).mediaDomains, [...mediaDomains].sort());
  }
});

test("explicitly adding recommended media keeps custom sites and enforces capacity", () => {
  const saved = ["cnn.com", "custom.example.org"];
  const updated = addRecommendedMediaSites(saved);
  assert.equal(updated.length, 144);
  assert.ok(updated.includes("custom.example.org"));
  assert.ok(updated.includes("techcrunch.com"));
  assert.deepEqual(saved, ["cnn.com", "custom.example.org"]);
  assert.deepEqual(addRecommendedMediaSites(updated), updated);
  const full = Array.from({ length: MAX_DOMAINS_PER_CATEGORY }, (_, i) => `custom${i}.example.org`);
  assert.throws(() => addRecommendedMediaSites(full), /250-site limit/);
  assert.equal(full.length, MAX_DOMAINS_PER_CATEGORY);
});

test("new installs block all five categories and the expanded site lists", () => {
  const settings = defaults();
  assert.deepEqual(settings.categories, { linkedin: true, youtube: true, media: true, shopping: true, reviews: true });
  assert.equal(settings.mediaDomains.length, 143);
  assert.equal(settings.shoppingDomains.length, 32);
  assert.equal(settings.reviewsDomains.length, 12);
  for (const site of ["linkedin.com", "youtube.com", "youtu.be", "cnn.com", "nytimes.com", "wsj.com", "reuters.com", "bbc.co.uk"]) {
    assert.ok(blockedDomains(settings).includes(site));
  }
});

test("temporary access defaults closed and rejects invalid expiry values", () => {
  assert.equal(defaults().linkedinAllowedUntil, 0);
  for (const value of ["tomorrow", -1, NaN, Infinity, true, 9e15]) {
    assert.throws(() => validateSettings({ ...defaults(), linkedinAllowedUntil: value }), /valid end time/);
    assert.equal(readSettings({ ...defaults(), linkedinAllowedUntil: value }).linkedinAllowedUntil, 0);
  }
  const today = new Date(2026, 10, 17, 11, 5).getTime();
  assert.equal(nextLocalMidnight(today), new Date(2026, 10, 18).getTime());
  const settings = { ...defaults(), linkedinAllowedUntil: nextLocalMidnight(today) };
  assert.equal(blockedDomains(settings, today).includes("linkedin.com"), false);
  assert.equal(blockedDomains(settings, settings.linkedinAllowedUntil).includes("linkedin.com"), true);
  assert.deepEqual(readSettings(settings), settings);
  assert.deepEqual(validateSettings(settings), settings);
  assert.equal(validateSettings({ ...settings, categories: { ...settings.categories, linkedin: false } }).linkedinAllowedUntil, 0);
});

test("YouTube's temporary setting migrates independently and rejects invalid dates", () => {
  const original = defaults();
  delete original.youtubeAllowedUntil;
  original.version = 8;
  original.linkedinAllowedUntil = new Date(2026, 10, 25).getTime();
  assert.deepEqual(readSettings(original), { ...original, version: defaults().version, youtubeAllowedUntil: 0 });
  for (const value of ["tomorrow", -1, NaN, Infinity, true, 9e15]) {
    assert.throws(() => validateSettings({ ...defaults(), youtubeAllowedUntil: value }), /valid end time/);
    assert.equal(readSettings({ ...defaults(), youtubeAllowedUntil: value }).youtubeAllowedUntil, 0);
  }
  const now = new Date(2026, 10, 24, 11).getTime();
  const settings = { ...defaults(), youtubeAllowedUntil: nextLocalMidnight(now) };
  for (const domain of ["youtube.com", "youtu.be"]) {
    assert.equal(blockedDomains(settings, now).includes(domain), false);
    assert.equal(blockedDomains(settings, settings.youtubeAllowedUntil).includes(domain), true);
  }
  assert.ok(blockedDomains(settings, now).includes("linkedin.com"));
  assert.deepEqual(validateSettings(settings), settings);
  assert.equal(validateSettings({ ...settings, categories: { ...settings.categories, youtube: false } }).youtubeAllowedUntil, 0);
});

test("subdomains, mobile, Shorts, ports, case, and trailing dots are matched", () => {
  const domains = blockedDomains(defaults());
  for (const url of ["https://youtube.com/shorts/123", "https://m.youtube.com/watch?v=1", "http://WWW.YouTube.COM:8080/", "https://youtube.com./watch?v=1"]) {
    assert.equal(matchBlockedDomain(url, domains), "youtube.com");
  }
  assert.equal(matchBlockedDomain("https://edition.cnn.com/world", domains), "cnn.com");
  assert.equal(matchBlockedDomain("https://news.google.com/topstories", domains), "news.google.com");
});

test("unrelated URLs and lookalike domains are never blocked", () => {
  const domains = blockedDomains(defaults());
  for (const url of ["https://notyoutube.com", "https://youtube.com.evil.test", "https://google.com/search?q=youtube.com", "https://google.com", "https://yahoo.com", "chrome://extensions", "about:blank", "file:///youtube.com", "not a URL"]) {
    assert.equal(matchBlockedDomain(url, domains), null, url);
  }
});

test("turning a category off removes all its domains without changing the others", () => {
  const settings = defaults();
  settings.categories.youtube = false;
  const domains = blockedDomains(settings);
  assert.equal(matchBlockedDomain("https://youtube.com", domains), null);
  assert.equal(matchBlockedDomain("https://youtu.be/abc", domains), null);
  assert.equal(matchBlockedDomain("https://cnn.com", domains), "cnn.com");
  settings.categories.media = false;
  settings.categories.linkedin = false;
  settings.categories.shopping = false;
  settings.categories.reviews = false;
  assert.deepEqual(blockedDomains(settings), []);
});

test("pasted URLs become canonical domains", () => {
  assert.equal(parseDomain("  https://WWW.BBC.COM/news?a=1  "), "bbc.com");
  assert.equal(parseDomain("cnn.com/world"), "cnn.com");
  assert.equal(parseDomain("edition.cnn.com"), "edition.cnn.com");
  assert.equal(parseDomain("https://cnn.com./"), "cnn.com");
  assert.equal(parseDomain("https://münich.de"), "xn--mnich-kva.de");
});

test("malformed, privileged, wildcard, local, and credential URLs are rejected", () => {
  for (const value of ["", " ", "*.com", "localhost", "127.0.0.1", "https://[::1]", "chrome://settings", "file:///tmp/page", "javascript:alert(1)", "https://a:b@example.org", "bad domain.com", "-bad.com", "https://a..com"]) {
    assert.throws(() => parseDomain(value), undefined, value);
  }
  assert.throws(() => parseMediaDomain("m.youtube.com"), /own controls/);
});

test("saved choices survive restarts, including an empty media list and disabled categories", () => {
  const settings = defaults();
  settings.mediaDomains = [];
  settings.categories.media = false;
  settings.focus = "Ship the proposal";
  assert.deepEqual(readSettings(settings), settings);
  assert.deepEqual(readSettings(null), defaults());
});

test("corrupt fields are recovered independently and defaults are not shared", () => {
  const state = readSettings({ version: defaults().version, focus: "Draft the report", categories: { youtube: false, media: "yes" }, mediaDomains: ["cnn.com", "garbage", "CNN.COM"] });
  assert.equal(state.focus, "Draft the report");
  assert.equal(state.categories.youtube, false);
  assert.equal(state.categories.media, true);
  assert.deepEqual(state.mediaDomains, ["cnn.com"]);
  state.mediaDomains.push("test.com");
  assert.equal(defaults().mediaDomains.includes("test.com"), false);
});

test("settings limits reject oversized or malformed input and empty reminders fall back", () => {
  assert.throws(() => validateSettings({ ...defaults(), focus: "a".repeat(161) }), /160/);
  assert.throws(() => validateSettings({ ...defaults(), reminder: "a".repeat(241) }), /240/);
  assert.throws(() => validateSettings({ ...defaults(), mediaDomains: Array(MAX_DOMAINS_PER_CATEGORY + 1).fill("cnn.com") }), /250/);
  assert.throws(() => validateSettings({ ...defaults(), shoppingDomains: Array(MAX_DOMAINS_PER_CATEGORY + 1).fill("amazon.com") }), /250/);
  assert.throws(() => validateSettings({ ...defaults(), reviewsDomains: Array(MAX_DOMAINS_PER_CATEGORY + 1).fill("yelp.com") }), /250/);
  assert.throws(() => validateSettings({ ...defaults(), categories: {} }), /category/);
  assert.equal(validateSettings({ ...defaults(), reminder: "  " }).reminder, defaults().reminder);
});

test("the reported Times of India URL and other IndiaTimes subdomains are blocked", () => {
  const domains = blockedDomains(defaults());
  for (const url of ["https://timesofindia.indiatimes.com/us", "https://m.timesofindia.indiatimes.com/", "https://economictimes.indiatimes.com/markets"]) {
    assert.equal(matchBlockedDomain(url, domains), "indiatimes.com");
  }
  for (const domain of ["ndtv.com", "hindustantimes.com", "thehindu.com", "indianexpress.com", "news18.com"]) {
    assert.equal(matchBlockedDomain(`https://www.${domain}/news`, domains), domain);
  }
  assert.equal(matchBlockedDomain("https://notindiatimes.com/us", domains), null);
  assert.equal(matchBlockedDomain("https://indiatimes.com.example.org/us", domains), null);
});

test("shopping includes country sites and short links while preserving AWS work URLs", () => {
  const settings = defaults();
  const domains = blockedDomains(settings);
  for (const domain of ["amazon.com", "amazon.in", "amazon.co.uk", "a.co", "ebay.com", "etsy.com", "flipkart.com", "temu.com", "target.com"]) {
    assert.equal(matchBlockedDomain(`https://${domain}/product/123`, domains), domain);
  }
  for (const url of ["https://aws.amazon.com/", "https://console.aws.amazon.com/", "https://docs.aws.amazon.com/", "https://developer.amazon.com/docs", "https://notamazon.com/", "https://amazon.com.example.org/"]) {
    assert.equal(matchBlockedDomain(url, domains), null, url);
  }
  settings.categories.shopping = false;
  assert.equal(matchBlockedDomain("https://amazon.com/", blockedDomains(settings)), null);
  assert.equal(matchBlockedDomain("https://timesofindia.indiatimes.com/us", blockedDomains(settings)), "indiatimes.com");
});

test("US news and Indian regional and entertainment sites are blocked together", () => {
  const domains = blockedDomains(defaults());
  for (const domain of ["cnn.com", "nytimes.com", "wsj.com", "latimes.com", "sfchronicle.com", "thehill.com",
    "jagran.com", "livehindustan.com", "anandabazar.com", "lokmat.com", "gujaratsamachar.com",
    "dailythanthi.com", "asianetnews.com", "tv9telugu.com", "tv9kannada.com", "thenewsminute.com",
    "pinkvilla.com", "bollywoodhungama.com", "filmibeat.com"]) {
    assert.equal(matchBlockedDomain(`https://www.${domain}/news`, domains), domain);
    assert.equal(matchBlockedDomain(`https://m.${domain}/article`, domains), domain);
    assert.equal(matchBlockedDomain(`https://${domain}.example.org/`, domains), null);
  }
});

test("v0.2 upgrades add US and Indian coverage once and preserve saved choices", () => {
  const stored = { ...defaults(), version: 3, focus: "Finish the release", reminder: "Return to the release.",
    mediaDomains: ["cnn.com", "local.example.org"], shoppingDomains: ["etsy.com"],
    categories: { linkedin: true, youtube: false, media: false, shopping: false } };
  const upgraded = readSettings(stored);
  assert.equal(upgraded.version, defaults().version);
  for (const domain of ["cnn.com", "local.example.org", "jagran.com", "pinkvilla.com", "latimes.com"]) {
    assert.ok(upgraded.mediaDomains.includes(domain), domain);
  }
  assert.equal(upgraded.mediaDomains.includes("indiatimes.com"), false);
  assert.equal(upgraded.mediaDomains.includes("bbc.com"), false);
  assert.deepEqual(upgraded.categories, { ...stored.categories, reviews: true });
  assert.deepEqual(upgraded.shoppingDomains, stored.shoppingDomains);
  assert.equal(upgraded.focus, stored.focus);
  assert.equal(upgraded.reminder, stored.reminder);
  upgraded.mediaDomains = upgraded.mediaDomains.filter((domain) => domain !== "jagran.com");
  assert.deepEqual(readSettings(upgraded), upgraded);
});

test("coverage upgrades preserve full custom lists and remain valid to save", () => {
  const mediaDomains = Array.from({ length: MAX_DOMAINS_PER_CATEGORY }, (_, i) => `site${i}.example.org`).sort();
  for (const version of [2, 3, 4]) {
    const upgraded = readSettings({ ...defaults(), version, mediaDomains });
    assert.deepEqual(upgraded.mediaDomains, mediaDomains);
    assert.deepEqual(validateSettings(upgraded), upgraded);
  }
});

test("new media gaps and review sites block independently, including country domains", () => {
  const settings = defaults();
  const domains = blockedDomains(settings);
  for (const domain of ["automobilwoche.de", "theinformation.com", "venturebeat.com", "siliconangle.com", ...settings.reviewsDomains]) {
    assert.equal(matchBlockedDomain(`https://www.${domain}/some/path`, domains), domain);
    assert.equal(matchBlockedDomain(`https://m.${domain}/`, domains), domain);
    assert.equal(matchBlockedDomain(`https://${domain}.example.org/`, domains), null);
  }
  settings.categories.reviews = false;
  assert.equal(matchBlockedDomain("https://www.yelp.com/search", blockedDomains(settings)), null);
  assert.equal(matchBlockedDomain("https://www.tripadvisor.in/Restaurants", blockedDomains(settings)), null);
  assert.equal(matchBlockedDomain("https://www.theinformation.com/", blockedDomains(settings)), "theinformation.com");
  assert.equal(matchBlockedDomain("https://www.amazon.com/", blockedDomains(settings)), "amazon.com");
});

test("v0.2.1 gains approved media and reviews without changing old preferences", () => {
  const stored = { version: 4, focus: "Finish the release", reminder: "Work on the release.",
    categories: { linkedin: true, youtube: false, media: true, shopping: false },
    mediaDomains: ["cnn.com", "custom.example.org"], shoppingDomains: [] };
  const upgraded = readSettings(stored);
  assert.deepEqual(upgraded.mediaDomains, ["automobilwoche.de", "cnn.com", "custom.example.org", "siliconangle.com", "theinformation.com", "venturebeat.com"]);
  assert.deepEqual(upgraded.categories, { ...stored.categories, reviews: true });
  assert.deepEqual(upgraded.reviewsDomains, defaults().reviewsDomains);
  assert.deepEqual(upgraded.shoppingDomains, stored.shoppingDomains);
  assert.equal(upgraded.focus, stored.focus);
  assert.equal(upgraded.reminder, stored.reminder);
  assert.deepEqual(validateSettings(upgraded), upgraded);
  upgraded.mediaDomains = upgraded.mediaDomains.filter((domain) => domain !== "theinformation.com");
  upgraded.reviewsDomains = [];
  upgraded.categories.reviews = false;
  assert.deepEqual(readSettings(upgraded), upgraded);
});

test("upgrading adds new coverage once without restoring removed old sites or overwriting custom text", () => {
  const stored = { version: 2, focus: "Finish the proposal", reminder: "Take a breath. Close this distraction and get back to your work.",
    categories: { linkedin: true, youtube: false, media: true }, mediaDomains: ["cnn.com", "local.example.org"] };
  const upgraded = readSettings(stored);
  assert.equal(upgraded.mediaDomains.includes("indiatimes.com"), true);
  assert.equal(upgraded.mediaDomains.includes("local.example.org"), true);
  assert.equal(upgraded.mediaDomains.includes("bbc.com"), false);
  assert.equal(upgraded.categories.youtube, false);
  assert.equal(upgraded.categories.shopping, true);
  assert.equal(upgraded.shoppingDomains.includes("amazon.com"), true);
  assert.equal(upgraded.focus, stored.focus);
  assert.equal(upgraded.reminder, stored.reminder);
  upgraded.mediaDomains = upgraded.mediaDomains.filter((domain) => domain !== "indiatimes.com");
  upgraded.shoppingDomains = [];
  upgraded.categories.shopping = false;
  assert.deepEqual(readSettings(upgraded), upgraded);
});
