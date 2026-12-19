import test from "node:test";
import assert from "node:assert/strict";
import { defaults, readSettings, validateSettings, parseNewsLink, activeMediaAllowances, nextTemporaryExpiry, blockedDomains, matchBlockedDomain } from "../extension/lib/settings.js";
import { buildRules } from "../extension/lib/rules.js";

const article = "https://siliconangle.com/engineering/example-demo-article/";

test("news links preserve the requested article and select its publisher precisely", () => {
  const domains = defaults().mediaDomains;
  assert.deepEqual(parseNewsLink(article, domains), { domain: "siliconangle.com", url: article });
  assert.deepEqual(parseNewsLink("  TechCrunch.com  ", domains), { domain: "techcrunch.com", url: "https://techcrunch.com/" });
  assert.equal(parseNewsLink("https://www.venturebeat.com/ai/story?utm_source=work#part", domains).domain, "venturebeat.com");
  assert.equal(parseNewsLink("https://timesofindia.indiatimes.com/us", domains).domain, "indiatimes.com");
  const withCredentials = new URL("https://cnn.com/");
  withCredentials.username = "fixture";
  withCredentials.password = "dummy";
  for (const link of ["", "file:///cnn.com", "javascript:alert(1)", withCredentials.href, "https://cnn.com.evil.test/story", "https://localhost/", "https://127.0.0.1/", "linkedin.com", "youtube.com", "amazon.com"]) {
    assert.throws(() => parseNewsLink(link, domains), undefined, link);
  }
});

test("news exceptions migrate closed and recover invalid data without losing other settings", () => {
  const old = { ...defaults(), version: 9, focus: "Keep my work", youtubeAllowedUntil: 9999999999999 };
  delete old.mediaAllowedUntil;
  assert.deepEqual(readSettings(old), { ...old, version: defaults().version, mediaAllowedUntil: {} });
  const input = { ...defaults(), mediaAllowedUntil: { "siliconangle.com": 9999999999999, "linkedin.com": 9999999999999, "techcrunch.com": "tomorrow" } };
  assert.deepEqual(readSettings(input).mediaAllowedUntil, { "siliconangle.com": 9999999999999 });
  assert.throws(() => validateSettings(input), /Temporary news access/);
  for (const bad of [null, [], "all", { "cnn.com": Infinity }, { "cnn.com": -1 }]) {
    assert.throws(() => validateSettings({ ...defaults(), mediaAllowedUntil: bad }));
  }
});

test("news expiry participates in the shared timer and matches in Chrome and Safari", () => {
  const now = new Date(2026, 11, 1, 10).getTime();
  const until = new Date(2026, 11, 2).getTime();
  const settings = { ...defaults(), mediaAllowedUntil: { "siliconangle.com": until, "techcrunch.com": now - 1 }, youtubeAllowedUntil: until + 1000 };
  assert.deepEqual(activeMediaAllowances(settings, now), [["siliconangle.com", until]]);
  assert.equal(nextTemporaryExpiry(settings, now), until);
  assert.equal(matchBlockedDomain(article, blockedDomains(settings, now)), null);
  assert.equal(matchBlockedDomain("https://m.siliconangle.com/story", blockedDomains(settings, now)), null);
  assert.equal(matchBlockedDomain("https://techcrunch.com/", blockedDomains(settings, now)), "techcrunch.com");
  for (const scheme of ["chrome-extension", "safari-web-extension"]) {
    const rules = buildRules(blockedDomains(settings, now), (path) => `${scheme}://test/${path}`, settings);
    assert.equal(rules.some((rule) => rule.condition.requestDomains.includes("siliconangle.com")), false);
    const restored = buildRules(blockedDomains(settings, until), (path) => `${scheme}://test/${path}`, settings);
    assert.equal(restored.some((rule) => rule.condition.requestDomains.includes("siliconangle.com")), true);
  }
  assert.deepEqual(validateSettings({ ...settings, categories: { ...settings.categories, media: false } }).mediaAllowedUntil, {});
});
