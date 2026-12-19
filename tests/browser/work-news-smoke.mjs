import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { chromium, executablePath, waitForReminder } from "./chromium.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), "stay-focused-news-"));
const artifacts = join(root, "test-results");
const article = "https://siliconangle.com/engineering/example-demo-article/";
const errors = [];
let context;
try {
  await mkdir(artifacts, { recursive: true });
  // A separate signed-out profile: never attach to the user's browser or its settings.
  context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: true, viewport: { width: 1100, height: 850 }, ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  });
  context.on("weberror", (error) => errors.push(error.error().message));
  await context.route(/^https?:\/\//, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Work article fixture</title><h1>Work article fixture</h1>" }));
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: join(root, "extension") });
  const base = `chrome-extension://${id}/`;
  const options = await context.newPage();
  await options.goto(base + "options.html");
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  const getState = () => options.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_STATE" })).data);
  const matchCount = (url) => options.evaluate(async (url) => (await chrome.declarativeNetRequest.testMatchOutcome({ url, type: "main_frame" })).matchedRules.length, url);
  assert.ok(await matchCount(article));
  const before = await getState();
  const popup = await context.newPage();
  await popup.goto(base + "popup.html");
  await popup.waitForFunction(() => !document.querySelector("#media-today").disabled);
  const workOpened = context.waitForEvent("page");
  await popup.locator("#media-today").click();
  const work = await workOpened;
  await work.waitForURL(base + "work-news.html");
  await work.waitForFunction(() => !document.querySelector("#work-link").disabled);

  async function allowAndOpen(link) {
    await work.locator("#work-link").fill(link);
    const opened = context.waitForEvent("page");
    await work.locator("#allow-and-open").click();
    const page = await opened;
    await page.waitForURL(link, { waitUntil: "commit" });
    // Extension-created tabs start before the test route attaches. Reload the
    // observed destination to use the deterministic fixture for the assertions.
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(page.url(), link);
    assert.equal(await page.title(), "Work article fixture");
    return page;
  }

  const silicon = await allowAndOpen(article);
  const after = await getState();
  const midnight = new Date(); midnight.setHours(24, 0, 0, 0);
  assert.deepEqual(after.settings, { ...before.settings, mediaAllowedUntil: { "siliconangle.com": midnight.getTime() } });
  assert.equal(await matchCount(article), 0);
  assert.equal(JSON.stringify(after.settings).includes("example-demo-article"), false);
  for (const url of ["https://techcrunch.com/", "https://venturebeat.com/", "https://cnn.com/", "https://amazon.com/", "https://linkedin.com/", "https://youtube.com/"]) assert.ok(await matchCount(url), url);
  // Save an options form that was opened before this exception was created.
  await options.locator("#focus").fill("Work research");
  await options.locator("#save").click();
  await options.waitForFunction(() => document.querySelector("#message").textContent.startsWith("Saved."));
  assert.equal((await getState()).settings.mediaAllowedUntil["siliconangle.com"], midnight.getTime());
  const techcrunch = await allowAndOpen("https://techcrunch.com/");
  const venturebeat = await allowAndOpen("https://venturebeat.com/");
  assert.equal(await work.locator("#allowed-sites li").count(), 3);
  await work.locator("#work-link").fill(article);
  await work.screenshot({ path: join(artifacts, "work-news-desktop.png"), fullPage: true });
  await work.setViewportSize({ width: 390, height: 844 });
  assert.equal(await work.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await work.screenshot({ path: join(artifacts, "work-news-mobile.png"), fullPage: true });
  await work.setViewportSize({ width: 1100, height: 850 });
  console.log("PASS: A pasted article opens at its exact URL; only the selected publishers are allowed, saved settings persist, and the page works at narrow widths.");

  await work.getByRole("button", { name: "Block TechCrunch now", exact: true }).click();
  await waitForReminder(techcrunch, base, "techcrunch.com");
  assert.equal(await matchCount(article), 0);
  assert.equal(await matchCount("https://venturebeat.com/"), 0);
  await techcrunch.locator("#work-news").waitFor({ state: "visible" });
  const reminderOpened = context.waitForEvent("page");
  await techcrunch.locator("#work-news").click();
  const reminderWork = await reminderOpened;
  await reminderWork.waitForURL(base + "work-news.html?site=techcrunch.com");
  await reminderWork.waitForFunction(() => document.querySelector("#work-link").value === "techcrunch.com");
  await reminderWork.close();
  const pageCount = context.pages().length;
  await work.locator("#work-link").fill("https://siliconangle.com.evil.test/");
  await work.locator("#allow-and-open").click();
  await work.waitForFunction(() => document.querySelector("#message").textContent.includes("not on your News"));
  assert.equal(context.pages().length, pageCount);
  assert.equal(Object.keys((await getState()).settings.mediaAllowedUntil).length, 2);

  const statusPopup = await context.newPage();
  await statusPopup.setViewportSize({ width: 368, height: 600 });
  await statusPopup.goto(base + "popup.html");
  await statusPopup.waitForFunction(() => document.querySelector("#media-state").textContent === "2 allowed");
  await statusPopup.locator("#focus").fill("Work research");
  await statusPopup.locator("#save-focus").click();
  await statusPopup.waitForFunction(() => document.querySelector("#focus-message").textContent === "Task saved.");
  const size = await statusPopup.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
  assert.ok(size.width <= 368 && size.height <= 600, JSON.stringify(size));
  await statusPopup.screenshot({ path: join(artifacts, "work-news-popup.png"), fullPage: true });
  console.log("PASS: Block now redirects the existing article, other exceptions remain active, the reminder offers work access, and invalid links never open.");

  const worker = context.serviceWorkers().find((entry) => entry.url().startsWith(base));
  await worker.evaluate(async () => {
    const realNow = Date.now;
    const settings = (await chrome.storage.local.get("settings")).settings;
    const expiry = Math.min(...Object.values(settings.mediaAllowedUntil));
    Date.now = () => expiry + 1; // Only this isolated test worker's clock changes.
    await chrome.alarms.create("stay-focused-linkedin-expiry", { when: realNow() + 100 });
  });
  await waitForReminder(silicon, base, "siliconangle.com");
  await waitForReminder(venturebeat, base, "venturebeat.com");
  assert.ok(await matchCount(article));
  assert.ok(await matchCount("https://venturebeat.com/"));
  assert.deepEqual(errors, []);
  console.log("PASS: The expiry alarm restores publisher blocking and redirects already-open articles. All checks passed in the isolated test profile.");
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
