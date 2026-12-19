import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { chromium, executablePath, waitForReminder } from "./chromium.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), "stay-focused-youtube-"));
const results = join(root, "test-results");
let context;
const fixture = `<!doctype html><html><head><title>YouTube layout fixture</title><style>
body{margin:0;font:16px system-ui}#masthead,#recommendations,#comments{padding:30px;background:#fff}#movie_player{width:640px;height:360px;background:#080f13;color:#fff}video{width:640px;height:300px}.ytp-chrome-controls{position:absolute;bottom:20px;left:20px}button{padding:12px}.ytp-title{position:absolute;top:10px}.ytp-ce-element{position:absolute;right:10px;top:60px}
</style></head><body><header id="masthead">Search and feed <a href="/">Home</a></header><main style="transform:translateZ(0)"><div id="movie_player"><video muted></video><div class="ytp-title">Channel promotions</div><div class="ytp-ce-element">Watch another video</div><div class="ytp-chrome-controls"><button class="ytp-play-button">Play</button><button class="ytp-next-button">Next video</button><span class="ytp-autonav-toggle-button-container"><button class="ytp-autonav-toggle-button" aria-checked="true">Autoplay</button></span></div></div><aside id="recommendations">Comedy and food recommendations</aside><section id="comments">Comments</section></main><script>
const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;const c=canvas.getContext('2d');c.fillStyle='#152822';c.fillRect(0,0,1280,720);c.fillStyle='#e7eed6';c.font='42px system-ui';c.fillText('Video-only layout test',380,350);const video=document.querySelector('video');video.srcObject=canvas.captureStream(1);setInterval(()=>{c.fillRect(10,10,1,1)},500);
document.querySelector('.ytp-play-button').onclick=()=>video.paused?video.play():video.pause();document.querySelector('.ytp-autonav-toggle-button').onclick=e=>e.target.setAttribute('aria-checked','false');
</script></body></html>`;

try {
  await mkdir(results, { recursive: true });
  context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: true, viewport: { width: 1280, height: 800 }, ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  });
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: join(root, "extension") });
  const base = `chrome-extension://${id}/`;
  const options = await context.newPage();
  options.on("pageerror", (error) => console.error("Options error:", error.message));
  await options.goto(base + "options.html");
  try {
    await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled, undefined, { timeout: 10000 });
  } catch (error) {
    console.error("Options startup:", await options.locator("body").innerText());
    console.error("Worker state:", await context.serviceWorkers()[0]?.evaluate(async () => ({
      rules: await chrome.declarativeNetRequest.getDynamicRules(),
      state: await chrome.runtime.sendMessage({ type: "GET_STATE" }),
    })).catch((failure) => failure.message));
    throw error;
  }
  const worker = context.serviceWorkers().find((entry) => entry.url().startsWith(base));
  assert.ok(worker, "Extension worker loaded");
  // Fixture metadata is explicit; this test does not claim real-video playback.
  await worker.evaluate(() => {
    const realFetch = globalThis.fetch;
    globalThis.testOriginalFetch = realFetch;
    globalThis.fetch = async (url, options) => {
      if (new URL(url).pathname !== "/oembed") return realFetch(url, options);
      const video = new URL(new URL(url).searchParams.get("url")).searchParams.get("v");
      if (video === "offline0001") throw new Error("Offline fixture");
      await new Promise((resolve) => setTimeout(resolve, 150));
      const titles = { official001: "OpenAI developer keynote", comedy00001: "Stand-up comedy special", foodVideo01: "Street food tour", develop0001: "Python API development tutorial", unknown0001: "A surprising discovery", shortMeta01: "OpenAI tip #Shorts", shortHint01: "OpenAI developer tip" };
      const official = ["official001", "shortMeta01", "shortHint01"].includes(video);
      return new Response(JSON.stringify({ title: titles[video] || "Unknown video", author_name: official ? "OpenAI" : "Other Creator", author_url: official ? "https://www.youtube.com/@OpenAI" : "https://www.youtube.com/@OtherCreator" }), { headers: { "content-type": "application/json" } });
    };
  });
  await context.route("https://www.youtube.com/watch**", (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  const page = await context.newPage();
  const visit = async (videoId, target = page) => {
    await target.goto(`https://www.youtube.com/watch?v=${videoId}`).catch((error) => {
      if (!/ERR_ABORTED|interrupted/.test(error.message)) throw error;
    });
  };
  const allowed = async () => page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "allowed");
  const blocked = async () => waitForReminder(page, base, "youtube.com");
  const save = async () => {
    await options.locator("#save").click();
    try { await options.waitForFunction(() => document.querySelector("#message").textContent.startsWith("Saved.")); }
    catch (error) { console.error("Save failed:", await options.locator("#message").innerText(), "page:", page.url()); throw error; }
  };

  await visit("U9mJuUkhUzk");
  await allowed();
  for (const selector of ["#masthead", "#recommendations", "#comments", ".ytp-title", ".ytp-next-button", ".ytp-ce-element", ".ytp-autonav-toggle-button-container"]) assert.equal(await page.locator(selector).isVisible(), false, selector);
  assert.equal(await page.locator(".ytp-play-button").isVisible(), true);
  assert.equal(await page.locator(".ytp-autonav-toggle-button").getAttribute("aria-checked"), "false");
  assert.deepEqual(await page.locator("#movie_player").boundingBox(), { x: 0, y: 0, width: 1280, height: 800 });
  await page.locator(".ytp-play-button").click();
  await page.waitForFunction(() => !document.querySelector("video").paused);
  await page.screenshot({ path: join(results, "youtube-video-only-fixture.png") });
  console.log("PASS: Approved video keeps a functioning player; feeds, comments, cards, next-video and autoplay controls are hidden.");

  await context.route(/https:\/\/(?:youtu\.be|m\.youtube\.com)\/.*/, (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  await context.route(/https:\/\/www\.youtube\.com\/(?:live|embed)\/.*/, (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  for (const url of ["https://youtu.be/U9mJuUkhUzk", "https://m.youtube.com/watch?v=U9mJuUkhUzk", "https://www.youtube.com/live/U9mJuUkhUzk", "https://www.youtube.com/embed/U9mJuUkhUzk"]) {
    await page.goto(url).catch((error) => { if (!/ERR_ABORTED|interrupted/.test(error.message)) throw error; });
    await page.waitForURL("https://www.youtube.com/watch?v=U9mJuUkhUzk");
    await allowed();
  }
  console.log("PASS: Short links, mobile links, live links and direct embed links reach the filtered desktop player.");

  // Native in-page navigation must hide/pause immediately and recheck the new ID.
  await page.evaluate(() => {
    document.dispatchEvent(new Event("yt-navigate-start"));
    history.pushState({}, "", "/watch?v=comedy00001");
    document.dispatchEvent(new Event("yt-navigate-finish"));
  });
  assert.equal(await page.locator("video").evaluate((video) => video.paused), true);
  await blocked();
  for (const id of ["comedy00001", "foodVideo01", "unknown0001", "offline0001"]) {
    await visit(id); await blocked();
    assert.ok(await page.locator("h1").innerText());
  }
  await visit("official001"); await allowed();
  console.log("PASS: Comedy, food, unknown and unavailable metadata are blocked; official OpenAI metadata is allowed; SPA navigation is rechecked.");

  // Feedback is tied to an actual decision and does not require copying a link.
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Right decision", exact: true }).click();
  await page.getByText("Report saved. Thank you.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Undo report", exact: true }).click();
  await page.getByText("Report undone.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Wrong—block this video", exact: true }).click();
  await blocked();
  await page.getByRole("button", { name: "Undo this video exception", exact: true }).waitFor();
  const correctionButton = await page.getByRole("button", { name: "Allow this video", exact: true }).boundingBox();
  assert.ok(correctionButton.y + correctionButton.height < 800, "Correction controls are visible without scrolling on a laptop");
  await page.screenshot({ path: join(results, "youtube-feedback-blocked.png"), fullPage: true });
  let reports = await options.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_YOUTUBE_FEEDBACK" })).data);
  assert.equal(reports.length, 1); assert.equal(reports[0].videoId, "official001");
  assert.equal(reports[0].originalDecision.action, "allow"); assert.equal(reports[0].correctedAction, "block");
  // A new tab cannot satisfy the persistence check with the previous reminder.
  const reopened = await context.newPage();
  await visit("official001", reopened);
  await waitForReminder(reopened, base, "youtube.com");
  const params = new URL(reopened.url()).searchParams;
  assert.equal(params.get("video"), "official001");
  assert.equal(params.get("reason"), "feedback-block");
  assert.equal(params.has("report"), false, "The new visit independently enforced the saved block");
  const override = () => options.evaluate(async () =>
    (await chrome.storage.local.get("youtube-override:official001"))["youtube-override:official001"]);
  assert.equal((await override())?.reportId, reports[0].id);
  const undoException = reopened.getByRole("button", { name: "Undo this video exception", exact: true });
  await undoException.click();
  try {
    await undoException.waitFor({ state: "detached", timeout: 10000 });
  } catch (error) {
    // Only diagnostic flags from this synthetic profile belong in CI output.
    const state = await reopened.evaluate(async () => {
      const root = document.querySelector("#stay-focused-feedback")?.shadowRoot;
      const status = root?.querySelector("[role=status]")?.textContent;
      const tab = await chrome.tabs.getCurrent();
      const views = await chrome.runtime.getContexts({ tabIds: [tab.id] });
      return {
        changedTab: status?.includes("Open the video again"),
        olderReport: status?.includes("manage older reports"),
        visibleUrl: Boolean(tab.url),
        sameUrl: tab.url === location.href,
        hasPendingUrl: Boolean(tab.pendingUrl),
        liveReminder: views.some(view => view.documentUrl === location.href && view.frameId === 0),
        panelMessage: Boolean(status),
        pageMessage: Boolean(document.querySelector("#message")?.textContent),
      };
    });
    console.error("Undo did not finish", { ...state, savedBlock: !!(await override()) });
    throw error;
  }
  assert.equal(await override(), undefined, "Undo removed the exact video block");
  const remaining = await options.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_YOUTUBE_FEEDBACK" })).data);
  assert.equal(remaining.length, 0, "Undo completed before the video was reopened");
  await reopened.close();
  await visit("official001"); await allowed();

  await visit("unknown0001"); await blocked();
  await page.getByRole("button", { name: "Allow this video", exact: true }).click();
  await page.waitForURL("https://www.youtube.com/watch?v=unknown0001"); await allowed();
  assert.equal(await page.locator("#recommendations").isVisible(), false);
  assert.equal(await page.locator("#comments").isVisible(), false);
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.screenshot({ path: join(results, "youtube-feedback-player.png") });
  reports = await options.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_YOUTUBE_FEEDBACK" })).data);
  assert.equal(reports.length, 1); assert.equal(reports[0].title, "A surprising discovery");
  assert.equal(reports[0].channel, "Other Creator"); assert.equal(reports[0].originalDecision.action, "block");
  assert.equal(reports[0].correctedAction, "allow"); assert.equal(reports[0].originalDecision.source, "local-rules");
  assert.equal(reports[0].originalDecision.model, null);

  const feedbackPage = await context.newPage(); await feedbackPage.goto(base + "feedback.html");
  await feedbackPage.getByText("1 saved report.", { exact: true }).waitFor();
  const downloadEvent = feedbackPage.waitForEvent("download"); await feedbackPage.locator("#export-feedback").click();
  const download = await downloadEvent; assert.match(download.suggestedFilename(), /^stay-focused-video-feedback-.*\.json$/);
  await feedbackPage.screenshot({ path: join(results, "youtube-feedback-reports.png"), fullPage: true });
  await feedbackPage.getByRole("button", { name: "Undo report & exception", exact: true }).click();
  await feedbackPage.getByText("No reports yet.", { exact: false }).waitFor();
  await blocked(); await feedbackPage.close();
  console.log("PASS: Good decisions, report-and-block, report-and-allow, exact overrides, Undo, prefilled metadata and feedback export work.");

  await visit("shortMeta01"); await blocked();
  await page.getByRole("button", { name: "Shorts stay blocked", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Shorts stay blocked", exact: true }).isDisabled(), true);
  const denied = await page.evaluate(async () => {
    const c = (await chrome.runtime.sendMessage({ type: "GET_YOUTUBE_FEEDBACK_CONTEXT" })).data;
    return chrome.runtime.sendMessage({ type: "SUBMIT_YOUTUBE_FEEDBACK", decisionId: c.decisionId, verdict: "incorrect", apply: true, reason: "work-session" });
  });
  assert.equal(denied.ok, false); assert.match(denied.error, /Shorts/);
  await visit("shortHint01"); await allowed();
  await page.evaluate(() => {
    const link = document.createElement("link"); link.rel = "canonical"; link.href = location.href; document.head.append(link);
    const duration = document.createElement("meta"); duration.setAttribute("itemprop", "duration"); duration.content = "PT25S"; document.head.append(duration);
    const video = document.querySelector("video");
    document.querySelector("#movie_player").classList.add("ad-showing"); video.dispatchEvent(new Event("loadedmetadata"));
  });
  assert.equal(await page.locator("html").getAttribute("data-stay-focused-youtube"), "allowed");
  await page.evaluate(() => document.querySelector("#movie_player").classList.remove("ad-showing"));
  await blocked(); await page.getByRole("button", { name: "Shorts stay blocked", exact: true }).waitFor();
  console.log("PASS: Detected Shorts and sub-minute videos cannot be allowed by feedback; short ads do not mislabel the video.");
  await visit("official001"); await allowed();

  await page.evaluate(() => {
    document.querySelector("#movie_player").classList.add("ad-showing");
    document.querySelector("video").dispatchEvent(new Event("ended"));
  });
  assert.equal(await page.locator("html").getAttribute("data-stay-focused-youtube"), "allowed");
  await page.evaluate(() => {
    document.querySelector("#movie_player").classList.remove("ad-showing");
    document.querySelector("video").dispatchEvent(new Event("ended"));
    history.pushState({}, "", "/watch?v=hS1YqcewH0c");
    document.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "pending");
  assert.equal(await page.locator("video").evaluate((video) => video.paused), true);
  assert.equal(await page.locator("#stay-focused-youtube-gate").isVisible(), true);
  console.log("PASS: Video completion stops the next video, while an ad ending does not end the work session.");

  await options.locator("#youtube-editor summary").click();
  await options.locator("#youtube-scope").selectOption("developer");
  await save();
  await visit("develop0001"); await allowed();
  await options.locator("#youtube-mode").selectOption("block");
  await save();
  await blocked();
  await visit("U9mJuUkhUzk"); await blocked();
  await options.locator("#youtube").uncheck();
  await save();
  await visit("U9mJuUkhUzk");
  await page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  assert.equal(await page.locator("#recommendations").isVisible(), true);
  await options.locator("#youtube").check();
  await options.locator("#youtube-mode").selectOption("work");
  await options.locator("#youtube-scope").selectOption("openai");
  await options.locator("#youtube-approved-videos").fill("https://www.youtube.com/watch?v=develop0001");
  await save();
  await visit("develop0001"); await allowed();
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  assert.equal(await options.locator("#youtube-approved-videos").inputValue(), "https://www.youtube.com/watch?v=develop0001");
  await options.locator("#youtube-editor summary").click();
  await options.screenshot({ path: join(results, "youtube-filter-settings.png"), fullPage: true });
  console.log("PASS: Scope, all-video blocking, disabling filtering, exact approvals and saved settings work.");

  // This profile is created in a temporary directory. None of these tests read
  // or modify the user's installed extension, settings, cookies, or signed-in tabs.
  await context.route("https://www.youtube.com/", (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 368, height: 600 });
  await popup.goto(base + "popup.html");
  await popup.locator("#youtube-today").waitFor({ state: "visible" });
  await popup.waitForFunction(() => !document.querySelector("#youtube-today").disabled);
  const originalSettings = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  const opened = context.waitForEvent("page");
  await popup.locator("#youtube-today").click();
  const youtubeHome = await opened;
  await youtubeHome.waitForURL("https://www.youtube.com/");
  // Chrome's extension-created tab starts before Playwright attaches its route.
  // Reload after attachment to use the deterministic fixture for assertions.
  await youtubeHome.reload({ waitUntil: "domcontentloaded" });
  await youtubeHome.waitForLoadState("domcontentloaded");
  await youtubeHome.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  await popup.waitForFunction(() => document.querySelector("#youtube-state").textContent === "Allowed today");
  await youtubeHome.locator("#recommendations").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  assert.equal(await popup.locator("#linkedin-state").textContent(), "Blocked");
  for (const id of ["media", "shopping", "reviews"]) assert.equal(await popup.locator(`#${id}-state`).textContent(), "Blocked");
  const currentSettings = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  const midnight = new Date(); midnight.setHours(24, 0, 0, 0);
  assert.deepEqual(currentSettings, { ...originalSettings, youtubeAllowedUntil: midnight.getTime() });
  await popup.screenshot({ path: join(results, "youtube-allowed-today.png"), fullPage: true });
  const dimensions = await popup.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, viewport: [innerWidth, innerHeight] }));
  assert.ok(dimensions.width <= dimensions.viewport[0] && dimensions.height <= dimensions.viewport[1], `Today controls must fit the Chrome popup: ${JSON.stringify(dimensions)}`);
  // Reloading Settings and saving an unrelated task must retain the temporary pass.
  await options.reload();
  await options.waitForFunction(() => !document.querySelector("#settings-fields").disabled);
  await options.locator("#focus").fill("Prepare a technical demo");
  await save();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings.youtubeAllowedUntil), midnight.getTime());
  await visit("unknown0001");
  await page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  await page.locator(".ytp-play-button").click();
  await page.waitForFunction(() => !document.querySelector("video").paused);
  console.log("PASS: The popup allows YouTube, opens a usable page, permits non-technical work videos, and preserves all other settings.");

  const approvedOpen = await context.newPage();
  await approvedOpen.goto("https://www.youtube.com/watch?v=develop0001");
  await approvedOpen.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  // Advance only this isolated extension worker's clock; the computer clock is untouched.
  await worker.evaluate(async () => {
    globalThis.beforeExpiryClock = Date.now;
    const until = (await chrome.storage.local.get("settings")).settings.youtubeAllowedUntil;
    Date.now = () => until + 1;
    await chrome.alarms.create("stay-focused-linkedin-expiry", { when: globalThis.beforeExpiryClock() + 100 });
  });
  await waitForReminder(youtubeHome, base, "youtube.com");
  await blocked();
  await approvedOpen.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "allowed");
  assert.equal(await approvedOpen.locator("#recommendations").isVisible(), false);
  assert.equal(await approvedOpen.locator(".ytp-play-button").isVisible(), true);
  // End the already-expired exception before restoring real time in this test profile.
  await popup.evaluate(async () => chrome.runtime.sendMessage({ type: "SET_YOUTUBE_TODAY", allow: false }));
  await worker.evaluate(() => { Date.now = globalThis.beforeExpiryClock; delete globalThis.beforeExpiryClock; });
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector("#youtube-state").textContent === "Work videos");
  console.log("PASS: The expiry alarm re-blocks an open feed and unapproved video, and restores video-only mode for an already-open approved video.");

  await popup.reload();
  await popup.waitForFunction(() => !document.querySelector("#youtube-today").disabled);
  const secondOpening = context.waitForEvent("page");
  await popup.locator("#youtube-today").click();
  const secondHome = await secondOpening;
  await secondHome.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
  await popup.locator("#youtube-today").click();
  await waitForReminder(secondHome, base, "youtube.com");
  await approvedOpen.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "allowed");
  assert.equal(await popup.locator("#youtube-state").textContent(), "Work videos");
  console.log("PASS: Restore YouTube filter now ends access early and immediately updates open YouTube tabs.");
  await popup.close();
  await youtubeHome.close();
  await approvedOpen.close();
  await secondHome.close();

  // In this isolated profile, check the real public page separately from fixtures.
  if (process.env.TEST_LIVE_YOUTUBE === "1") {
    // This ID has not been looked up by the fixture metadata provider, so its
    // worker cache entry cannot contain a synthetic title/channel.
    const liveVideo = "hS1YqcewH0c";
    await worker.evaluate(() => {
      globalThis.testFetchEvents = [];
      globalThis.fetch = async (...args) => {
        try {
          const response = await globalThis.testOriginalFetch(...args);
          globalThis.testFetchEvents.push({ status: response.status, metadata: await response.clone().json().catch(() => null) });
          return response;
        } catch (error) { globalThis.testFetchEvents.push({ error: error.message }); throw error; }
      };
    });
    const metadata = await options.evaluate(async () => {
      const response = await fetch("https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DU9mJuUkhUzk&format=json", { credentials: "omit" });
      if (!response.ok) return { status: response.status };
      const { title, author_url } = await response.json();
      return { title, author_url };
    });
    console.log("LIVE metadata:", metadata);
    await options.locator("#youtube-approved-videos").fill(""); await save();
    await context.unroute("https://www.youtube.com/watch**");
    await visit(liveVideo);
    await page.bringToFront();
    try { await allowed(); }
    catch (error) {
      console.error("LIVE approval failure:", page.url(), await page.locator("body").innerText(), await worker.evaluate(() => globalThis.testFetchEvents));
      throw error;
    }
    await page.locator("#movie_player").waitFor({ state: "visible", timeout: 20000 });
    await page.locator(".ytp-large-play-button").click({ timeout: 10000 });
    const playback = await page.waitForFunction(() => {
      const video = document.querySelector("#movie_player video");
      return video && !video.paused && video.currentTime > 2 && video.readyState >= 2;
    }, undefined, { timeout: 20000 }).then(() => true, () => false);
    await page.screenshot({ path: join(results, "youtube-live-player.png") });
    console.log("LIVE playback:", playback, await page.locator("#movie_player").innerText());
    if (!playback) {
      const diagnostics = () => page.evaluate(() => Array.from(document.querySelectorAll("video")).map((v) => ({ paused: v.paused, time: v.currentTime, duration: v.duration, readyState: v.readyState, networkState: v.networkState, error: v.error?.message, sourceType: v.currentSrc.split(":")[0] })));
      console.log("LIVE media state:", await diagnostics());
      await options.locator("#youtube").uncheck(); await save();
      await visit(liveVideo);
      await page.bringToFront();
      await page.waitForFunction(() => document.documentElement.getAttribute("data-stay-focused-youtube") === "off");
      if (await page.locator(".ytp-large-play-button").isVisible()) await page.locator(".ytp-large-play-button").click({ timeout: 1000 }).catch(() => {});
      const baseline = await page.waitForFunction(() => { const v = document.querySelector("video"); return v && !v.paused && v.currentTime > 2 && v.readyState >= 2; }, undefined, { timeout: 20000 }).then(() => true, () => false);
      console.log("LIVE playback with filtering disabled:", baseline, await diagnostics());
    }
    assert.equal(playback, true, "Real public video playback in the isolated browser");
    console.log("LIVE: Real YouTube page plays in the video-only layout.");
  }
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
