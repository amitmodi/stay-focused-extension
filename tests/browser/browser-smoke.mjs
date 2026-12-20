import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { chromium, executablePath, waitForReminder } from "./chromium.mjs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaults, blockedDomains } from "../../extension/lib/settings.js";
import { originalMediaList } from "../fixtures/original-media-list.js";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const extension = join(root, "extension");
const results = join(root, "test-results");
const profile = await mkdtemp(join(tmpdir(), "stay-focused-test-"));
let context;
const errors = [];
const launch = async () => {
  const browserContext = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true, viewport: { width: 1280, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  });
  browserContext.on("weberror", (error) => errors.push(error.error().message));
  return browserContext;
};
const expectText = async (page, selector, expected) => {
  await page.waitForFunction(({ selector, expected }) => document.querySelector(selector)?.textContent.includes(expected), { selector, expected });
};

try {
  await mkdir(results, { recursive: true });
  context = await launch();
  const browserSession = await context.browser().newBrowserCDPSession();
  const { id } = await browserSession.send("Extensions.loadUnpacked", { path: extension });
  const base = `chrome-extension://${id}/`;
  let options = await context.newPage();
  await options.goto(`${base}options.html`);
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  const license = options.locator("#license");
  const summary = license.locator("summary");
  await summary.click();
  const normalized = (text) => text.trim().replace(/\s+/g, " ");
  assert.equal(normalized(await license.innerText()), normalized(await readFile(join(root, "LICENSE"), "utf8")));
  await summary.click();
  console.log("PASS: Settings displays the complete MIT notice offline.");
  const getState = () => options.evaluate(async () => {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (!response.ok) throw new Error(response.error);
    return response.data;
  });
  const matches = async (url, type = "main_frame") => options.evaluate(async ({ url, type }) => {
    const outcome = await chrome.declarativeNetRequest.testMatchOutcome({ url, type });
    return outcome.matchedRules.length;
  }, { url, type });
  const save = async () => {
    await options.locator("#save").click();
    await expectText(options, "#message", "Saved.");
  };
  const visitBlocked = async (url) => {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" }).catch((error) => {
      if (!/ERR_ABORTED|interrupted by another navigation/.test(error.message)) throw error;
    });
    try { await waitForReminder(page, base); }
    catch (error) { throw new Error("Missing work reminder for " + new URL(url).hostname, { cause: error }); }
    await expectText(page, "#protection-label", "Site blocked");
    return page;
  };

  assert.equal((await getState()).activeDomains.length, blockedDomains(defaults()).length);
  for (const domain of blockedDomains(defaults())) {
    assert.ok(await matches(`https://${domain}/some/path`), `Missing rule: ${domain}`);
    assert.ok(await matches(`http://m.${domain}:8080/deep/path`), `Missing subdomain/port rule: ${domain}`);
    assert.ok(await matches(`https://${domain}./`), `Missing trailing-dot rule: ${domain}`);
  }
  for (const url of ["https://notyoutube.com/", "https://youtube.com.example.org/", "https://google.com/search?q=youtube.com", "https://google.com/", "https://yahoo.com/", "https://aws.amazon.com/", "https://console.aws.amazon.com/", "https://docs.aws.amazon.com/", "https://developer.amazon.com/", "https://indiatimes.com.example.org/"]) {
    assert.equal(await matches(url), 0, `Unexpected block: ${url}`);
  }
  assert.equal(await matches("https://youtube.com/embed/123", "sub_frame"), 0);
  console.log(`PASS: Chrome's rule engine matches ${blockedDomains(defaults()).length} domains and subdomains, while excluding lookalikes, AWS work URLs, and embedded frames.`);

  const stuck = { ...defaults(), version: 5, mediaDomains: [...originalMediaList], focus: "Finish the proposal" };
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), stuck);
  await options.waitForFunction(async (version) => {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return response.ok && response.data.settings.version === version && response.data.settings.mediaDomains.length === 143;
  }, defaults().version);
  assert.equal((await getState()).settings.focus, stuck.focus);
  const repairedVisit = await visitBlocked("https://techcrunch.com/");
  await repairedVisit.close();
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  assert.equal(await options.locator("#media-count").textContent(), "(143 domains)");
  assert.equal(await options.evaluate(async () => (await chrome.storage.local.get("settings")).settings.mediaDomains.length), 143);

  // Customized current lists remain unchanged until the user asks to expand them.
  const customized = { ...defaults(), mediaDomains: [...originalMediaList, "edition.cnn.com"], focus: "Keep my current task" };
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), customized);
  await options.waitForFunction(async () => {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return response.ok && response.data.settings.mediaDomains.length === 21;
  });
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  await options.locator("#media-editor summary").click();
  await options.locator("#media-add-recommended").click();
  await expectText(options, "#media-domain-message", "123 recommended sites added. Save to apply.");
  assert.equal((await getState()).settings.mediaDomains.length, 21);
  await save();
  const expanded = await getState();
  assert.equal(expanded.settings.mediaDomains.length, 144);
  assert.ok(expanded.settings.mediaDomains.includes("edition.cnn.com"));
  assert.equal(expanded.settings.focus, customized.focus);
  await options.locator("#media-add-recommended").click();
  await expectText(options, "#media-domain-message", "already on your list");
  const expandedVisit = await visitBlocked("https://techcrunch.com/");
  await expandedVisit.close();
  await options.screenshot({ path: join(results, "media-list-repair.png"), fullPage: true });
  console.log("PASS: The stuck 20-site list expands to 143, TechCrunch redirects, and explicit list expansion preserves custom sites and task text.");

  const legacy = { version: 2, focus: "Finish the project proposal", reminder: "Finish the release before reading the news.",
    categories: { linkedin: true, youtube: false, media: true }, mediaDomains: ["cnn.com", "nytimes.com", "wsj.com"] };
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), legacy);
  await options.waitForFunction(async (version) => {
    const { data } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return data.settings.version === version && data.activeDomains.includes("indiatimes.com") &&
      data.activeDomains.includes("amazon.com") && data.activeDomains.includes("jagran.com") && data.activeDomains.includes("latimes.com");
  }, defaults().version);
  const migrated = await getState();
  assert.equal(migrated.settings.reminder, legacy.reminder);
  assert.equal(migrated.settings.focus, legacy.focus);
  assert.equal(migrated.settings.categories.youtube, false);
  assert.equal(migrated.settings.mediaDomains.includes("bbc.com"), false);
  assert.equal(await options.evaluate(async () => (await chrome.storage.local.get("settings")).settings.version), defaults().version);
  const previousRelease = { ...legacy, version: 3, shoppingDomains: ["etsy.com"],
    categories: { ...legacy.categories, shopping: false } };
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), previousRelease);
  await options.waitForFunction(async (version) => {
    const { data } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return data.settings.version === version && data.activeDomains.includes("jagran.com") && data.activeDomains.includes("latimes.com");
  }, defaults().version);
  const upgraded = await getState();
  assert.equal(upgraded.settings.mediaDomains.includes("indiatimes.com"), false);
  assert.equal(upgraded.settings.focus, previousRelease.focus);
  assert.equal(upgraded.settings.reminder, previousRelease.reminder);
  assert.deepEqual(upgraded.settings.categories, { ...previousRelease.categories, reviews: true });
  assert.deepEqual(upgraded.settings.shoppingDomains, previousRelease.shoppingDomains);
  assert.ok(await matches("https://www.jagran.com/news"));
  assert.ok(await matches("https://www.latimes.com/"));
  const v021 = { ...previousRelease, version: 4 };
  await options.evaluate((settings) => chrome.storage.local.set({ settings }), v021);
  await options.waitForFunction(async (version) => {
    const { data } = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    return data.settings.version === version && data.activeDomains.includes("theinformation.com") && data.activeDomains.includes("yelp.com");
  }, defaults().version);
  const withReviews = await getState();
  assert.deepEqual(withReviews.settings.categories, { ...v021.categories, reviews: true });
  assert.deepEqual(withReviews.settings.reviewsDomains, defaults().reviewsDomains);
  assert.equal(withReviews.settings.focus, v021.focus);
  assert.equal(withReviews.settings.reminder, v021.reminder);
  assert.deepEqual(withReviews.settings.shoppingDomains, v021.shoppingDomains);
  assert.equal(withReviews.settings.mediaDomains.includes("indiatimes.com"), false);
  assert.equal(withReviews.settings.mediaDomains.includes("jagran.com"), false);
  assert.ok(await matches("https://www.yelp.com/search"));
  assert.ok(await matches("https://www.theinformation.com/"));
  const migrationResponse = await options.evaluate((settings) => chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings }), defaults());
  assert.equal(migrationResponse.ok, true);
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  console.log("PASS: Existing v0.1, v0.2, and v0.2.1 settings gain approved coverage without losing custom text, category choices, or previous removals.");

  await options.locator("#focus").fill("Finish the project proposal");
  await options.locator("#reminder").fill("Close this site and return to your task.");
  await save();
  await options.screenshot({ path: join(results, "settings.png"), fullPage: true });
  await options.setViewportSize({ width: 390, height: 844 });
  assert.equal(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await options.screenshot({ path: join(results, "settings-mobile.png"), fullPage: true });
  await options.setViewportSize({ width: 1280, height: 900 });

  // Work mode lets short links reach the video check. Serve an inert document
  // so the extension must reject this invalid ID without a live YouTube redirect.
  await context.route("https://youtu.be/123", (route) => route.fulfill({
    contentType: "text/html", body: "<!doctype html><title>Invalid short link</title>",
  }));
  for (const url of ["https://www.linkedin.com/feed/", "https://m.youtube.com/shorts/123", "https://youtu.be/123", "https://edition.cnn.com/world", "https://nytimes.com/", "https://wsj.com/", "https://reuters.com/", "https://news.google.com/", "https://techcrunch.com/", "https://timesofindia.indiatimes.com/us", "https://economictimes.indiatimes.com/", "https://www.jagran.com/", "https://www.pinkvilla.com/", "https://www.latimes.com/", "https://www.amazon.com/", "https://www.amazon.in/", "https://www.flipkart.com/", "https://www.ebay.com/", "https://www.target.com/"]) {
    const page = await visitBlocked(url);
    assert.equal(await page.locator("#current-focus").textContent(), "Finish the project proposal");
    await page.reload();
    await expectText(page, "#protection-label", "Site blocked");
    if (url.includes("linkedin")) {
      await page.screenshot({ path: join(results, "reminder.png"), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: join(results, "reminder-mobile.png"), fullPage: true });
    }
    await page.close();
  }
  console.log("PASS: Real navigation and reloads block LinkedIn, YouTube, Times of India, US news, Indian regional and entertainment news, and shopping.");

  for (const url of ["https://www.theinformation.com/", "https://venturebeat.com/", "https://siliconangle.com/", "https://www.automobilwoche.de/", "https://www.yelp.com/search", "https://www.tripadvisor.in/Restaurants", "https://www.opentable.com/", "https://www.zomato.com/", "https://www.theinfatuation.com/"]) {
    const page = await visitBlocked(url);
    assert.equal(await page.locator("#current-focus").textContent(), "Finish the project proposal");
    await page.close();
  }
  console.log("PASS: All four approved news sites, Yelp, and similar review and dining sites show the work reminder.");

  await options.locator("#youtube").uncheck();
  await save();
  assert.equal(await matches("https://youtube.com/"), 0);
  await context.route("https://www.youtube.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Already open test tab</title><p>Fixture for an existing YouTube tab.</p>" }));
  const existing = await context.newPage();
  await existing.goto("https://www.youtube.com/already-open");
  assert.equal(await existing.title(), "Already open test tab");
  await options.locator("#youtube").check();
  await save();
  await waitForReminder(existing, base, "youtube.com");
  await existing.close();
  await context.unroute("https://www.youtube.com/**");
  console.log("PASS: Category changes apply immediately, including replacing already-open distracting tabs.");

  await options.locator("#shopping").uncheck();
  await save();
  assert.equal(await matches("https://amazon.com/"), 0);
  assert.ok(await matches("https://timesofindia.indiatimes.com/us"));
  await options.locator("#shopping").check();
  await save();
  assert.ok(await matches("https://amazon.com/"));

  await options.locator("#media-editor summary").click();
  await options.getByRole("button", { name: "Remove bbc.com", exact: true }).click();
  await save();
  assert.equal(await matches("https://bbc.com/news"), 0);
  assert.ok(await matches("https://bbc.co.uk/news"));
  await options.locator("#media-new-domain").fill("https://www.bbc.com/news");
  await options.locator("#media-add-domain").click();
  await save();
  assert.ok(await matches("https://bbc.com/news"));
  await options.locator("#media-new-domain").fill("*.com");
  await options.locator("#media-add-domain").click();
  await expectText(options, "#media-domain-message", "full website");
  await options.locator("#media-new-domain").fill("");
  await options.locator("#media-editor summary").click();
  await options.locator("#shopping-editor summary").click();
  await options.getByRole("button", { name: "Remove etsy.com", exact: true }).click();
  await save();
  assert.equal(await matches("https://etsy.com/"), 0);
  await options.locator("#shopping-new-domain").fill("https://www.etsy.com/shop/test");
  await options.locator("#shopping-add-domain").click();
  await save();
  assert.ok(await matches("https://etsy.com/"));
  await options.locator("#shopping-editor summary").click();
  console.log("PASS: Independent shopping controls, editable media and shopping lists, pasted URLs, and invalid-domain feedback.");

  await options.locator("#reviews").uncheck();
  await save();
  assert.equal(await matches("https://www.yelp.com/"), 0);
  assert.ok(await matches("https://www.amazon.com/"));
  assert.ok(await matches("https://www.theinformation.com/"));
  await options.locator("#reviews").check();
  await save();
  assert.ok(await matches("https://www.yelp.com/"));
  await options.locator("#reviews-editor summary").click();
  await options.getByRole("button", { name: "Remove yelp.com", exact: true }).click();
  await save();
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  assert.equal(await matches("https://www.yelp.com/"), 0);
  assert.ok(await matches("https://www.yelp.ca/"));
  await options.locator("#reviews-editor summary").click();
  await options.locator("#reviews-new-domain").fill("https://www.yelp.com/search");
  await options.locator("#reviews-add-domain").click();
  await save();
  assert.ok(await matches("https://www.yelp.com/"));
  await options.locator("#reviews-editor summary").click();
  console.log("PASS: Reviews and dining have an independent switch and editable list, with removals preserved on reload.");

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 368, height: 600 });
  await popup.goto(`${base}popup.html`);
  await expectText(popup, "#status-label", "Blocking is on");
  await popup.locator("#focus").fill("Finish the project proposal");
  await popup.locator("#save-focus").click();
  await expectText(popup, "#focus-message", "Task saved.");
  await expectText(popup, "#reviews-state", "Blocked");
  await expectText(popup, "#reviews-description", "12 domains");
  assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), true, "Popup must fit Chrome's 600px height with all five controls");
  await popup.screenshot({ path: join(results, "popup.png"), fullPage: true });
  await popup.close();
  assert.deepEqual(errors, []);

  await context.close();
  context = await launch();
  // CDP loads unpacked test extensions for one browser session; reattach the
  // same extension to the same isolated profile while keeping its saved data.
  const restartSession = await context.browser().newBrowserCDPSession();
  const reloaded = await restartSession.send("Extensions.loadUnpacked", { path: extension });
  assert.equal(reloaded.id, id);
  options = await context.newPage();
  await options.goto(`${base}options.html`);
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  assert.equal((await getState()).settings.focus, "Finish the project proposal");
  assert.equal((await getState()).activeDomains.length, blockedDomains(defaults()).length);
  const restarted = await visitBlocked("https://youtube.com/");
  await restarted.close();
  console.log("PASS: Settings and blocking survive a full browser restart.");

  const safeTab = await context.newPage();
  await safeTab.goto("about:blank");
  await safeTab.bringToFront();
  const reminder = await visitBlocked("https://cnn.com/");
  const closed = reminder.waitForEvent("close");
  await reminder.locator("#back-to-work").click();
  await closed;
  assert.equal(safeTab.isClosed(), false);
  assert.equal(await safeTab.evaluate(() => document.visibilityState), "visible");

  const last = await visitBlocked("https://nytimes.com/");
  for (const page of context.pages()) if (page !== last) await page.close();
  const freshTab = context.waitForEvent("page");
  const lastClosed = last.waitForEvent("close");
  await last.locator("#back-to-work").click();
  await lastClosed;
  assert.equal((await freshTab).isClosed(), false);
  console.log("PASS: Back to work returns to an existing tab or opens a fresh one without closing the window.");
  assert.deepEqual(errors, []);
  console.log(`Browser smoke test passed. Screenshots: ${results}`);
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
