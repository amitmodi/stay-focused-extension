import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { safariManifest } from "../scripts/lib/safari.mjs";
import { buildRules } from "../extension/lib/rules.js";
import { blockedDomains, defaults } from "../extension/lib/settings.js";
import { updateToolbar } from "../extension/lib/platform.js";

test("Safari manifest retains scoped permissions and shared entry points without Chrome-only keys", async () => {
  const chrome = JSON.parse(await readFile(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  const original = structuredClone(chrome);
  const safari = safariManifest(chrome);
  assert.deepEqual(chrome, original);
  assert.equal(safari.minimum_chrome_version, undefined);
  assert.equal(safari.incognito, undefined);
  assert.equal(safari.browser_specific_settings.safari.strict_min_version, "17.2");
  for (const key of ["permissions", "host_permissions", "optional_host_permissions", "background", "action", "options_page", "web_accessible_resources", "content_security_policy"]) {
    assert.deepEqual(safari[key], chrome[key]);
  }
});

test("Safari redirects use a query-free resource path and retain Amazon work exclusions", () => {
  const origin = "safari-web-extension://43AB74A1-0AD8-4025-B690-75D68F028459/";
  const rules = buildRules(blockedDomains(defaults()), (path) => origin + path)
    .filter((rule) => rule.action.type === "redirect");
  assert.equal(rules.length, 190);
  for (const rule of rules) {
    assert.equal(rule.action.redirect.url, undefined);
    const url = new URL(rule.action.redirect.extensionPath, origin);
    assert.equal(url.protocol, "safari-web-extension:");
    assert.equal(url.pathname, "/blocked.html");
    assert.equal(url.search, "");
    assert.deepEqual(rule.condition.resourceTypes, ["main_frame"]);
  }
  assert.deepEqual(rules.find((rule) => rule.condition.requestDomains[0] === "amazon.com").condition.excludedRequestDomains, ["aws.amazon.com", "developer.amazon.com"]);
});

test("Safari explicitly allows Amazon work hosts while more specific user blocks win", () => {
  const safari = (path) => "safari-web-extension://test/" + path;
  const allow = (rules) => rules.find((rule) => rule.action.type === "allow");
  const rules = buildRules(["amazon.com", "private.aws.amazon.com"], safari);
  const work = allow(rules);
  assert.ok(work);
  assert.deepEqual(work.condition, {
    requestDomains: ["aws.amazon.com", "developer.amazon.com"], resourceTypes: ["main_frame"],
  });
  assert.ok(work.priority > rules.find((rule) => rule.condition.requestDomains[0] === "amazon.com").priority);
  assert.ok(work.priority < rules.find((rule) => rule.condition.requestDomains[0] === "private.aws.amazon.com").priority);
  assert.deepEqual(allow(buildRules(["amazon.com", "aws.amazon.com"], safari)).condition.requestDomains, ["developer.amazon.com"]);
  assert.equal(allow(buildRules(["amazon.com", "aws.amazon.com", "developer.amazon.com"], safari)), undefined);
  assert.equal(allow(buildRules(["amazon.in"], safari)), undefined);
  assert.equal(allow(buildRules(["amazon.com"], (path) => "chrome-extension://test/" + path)), undefined);
});

test("Chrome redirects retain their domain labels without recording the visited URL", () => {
  const rules = buildRules(["indiatimes.com", "youtube.com"], (path) => `chrome-extension://test/${path}`);
  for (const rule of rules) {
    const url = new URL(rule.action.redirect.url);
    assert.equal(url.protocol, "chrome-extension:");
    assert.equal(url.searchParams.get("site"), rule.condition.requestDomains[0]);
    assert.equal(url.pathname, "/blocked.html");
  }
});

test("unsupported toolbar styling cannot interrupt core extension functionality", async () => {
  const titles = [];
  for (const setBadgeText of [undefined, () => { throw new Error("Unsupported"); }, async () => { throw new Error("Unavailable"); }]) {
    await updateToolbar({ action: { setBadgeText, setTitle: ({ title }) => titles.push(title) } }, { text: "ON", color: "#244d3d", title: "Blocking is on" });
  }
  assert.deepEqual(titles, ["Blocking is on", "Blocking is on", "Blocking is on"]);
});
