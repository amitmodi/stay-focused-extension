import test from "node:test";
import assert from "node:assert/strict";
import { defaults, readSettings, validateSettings } from "../extension/lib/settings.js";
import { youtubeVideo, parseApprovedVideo, classifyYouTubeVideo, createYouTubeChecker } from "../extension/lib/youtube.js";
import { buildRules } from "../extension/lib/rules.js";

test("YouTube links accept individual videos and reject feeds, Shorts, lookalikes and ambiguous IDs", () => {
  for (const url of ["https://www.youtube.com/watch?v=U9mJuUkhUzk", "https://m.youtube.com/watch?t=90&v=U9mJuUkhUzk", "https://youtu.be/U9mJuUkhUzk", "https://www.youtube.com/live/U9mJuUkhUzk", "https://www.youtube.com/embed/U9mJuUkhUzk"]) {
    assert.equal(youtubeVideo(url)?.id, "U9mJuUkhUzk", url);
  }
  for (const url of ["https://www.youtube.com/", "https://www.youtube.com/results?search_query=OpenAI", "https://www.youtube.com/shorts/U9mJuUkhUzk", "https://www.youtube.com/playlist?list=123", "https://www.youtube.com/watch?v=U9mJuUkhUzk&v=otherVideo1", "https://www.youtube.com.evil.test/watch?v=U9mJuUkhUzk", "https://youtube.com@example.org/watch?v=U9mJuUkhUzk", "javascript:alert(1)", "https://youtube.com:444/watch?v=U9mJuUkhUzk", "https://youtube.com/watch?v=short"]) assert.equal(youtubeVideo(url), null, url);
  assert.equal(parseApprovedVideo(" U9mJuUkhUzk "), "U9mJuUkhUzk");
  assert.throws(() => parseApprovedVideo("https://youtube.com/shorts/U9mJuUkhUzk"), /Shorts/);
});

test("official OpenAI is allowed while comedy, food and unverified channels stay blocked", () => {
  const settings = { ...defaults(), youtubeApprovedVideos: [] };
  assert.equal(classifyYouTubeVideo("videoId0001", { title: "OpenAI DevDay: Developer Keynote", author_url: "https://www.youtube.com/@OpenAI" }, settings).allowed, true);
  for (const title of ["Stand-up comedy special", "Best street food", "Cooking recipes", "My funny AI pranks"]) {
    assert.equal(classifyYouTubeVideo("videoId0001", { title, author_url: "https://www.youtube.com/@OpenAI" }, settings).allowed, false);
  }
  for (const author_url of ["https://youtube.com.evil.test/@OpenAI", "https://www.youtube.com/@OpenAIFan", "https://www.youtube.com/@NotOpenAI"]) {
    assert.equal(classifyYouTubeVideo("videoId0001", { title: "OpenAI DevDay", author_url }, settings).allowed, false);
  }
  assert.equal(classifyYouTubeVideo("videoId0001", null, settings).allowed, false);
  assert.equal(classifyYouTubeVideo("videoId0001", { title: "AI changes everything", author_url: "https://youtube.com/@Creator" }, settings).allowed, false);
});

test("broader developer topics are opt-in and approved video exceptions are exact", () => {
  const settings = { ...defaults(), youtubeScope: "developer", youtubeApprovedVideos: ["customVid01"] };
  const metadata = { title: "Python API development tutorial", author_url: "https://youtube.com/@Teacher" };
  assert.equal(classifyYouTubeVideo("videoId0001", metadata, settings).allowed, true);
  assert.equal(classifyYouTubeVideo("videoId0001", { ...metadata, title: "Python programmer reacts to funny food videos" }, settings).allowed, false);
  assert.equal(classifyYouTubeVideo("customVid01", null, settings).allowed, true);
  assert.equal(classifyYouTubeVideo("customVid02", null, settings).allowed, false);
});

test("metadata checks fail closed, use no cookies, and reevaluate cached results against current preferences", async () => {
  let calls = 0;
  const checker = createYouTubeChecker(async (url, options) => {
    calls++;
    assert.equal(new URL(url).origin, "https://www.youtube.com");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    return { ok: true, json: async () => ({ title: "Python API development", author_url: "https://youtube.com/@Teacher" }) };
  });
  const narrow = { ...defaults(), youtubeApprovedVideos: [] };
  assert.equal((await checker("videoId0001", narrow)).allowed, false);
  assert.equal((await checker("videoId0001", { ...narrow, youtubeScope: "developer" })).allowed, true);
  assert.equal(calls, 1);
  const failure = createYouTubeChecker(async () => { throw new Error("offline"); });
  assert.deepEqual(await failure("videoId0001", narrow), { allowed: false, reason: "unverified-video" });
  assert.equal((await failure("U9mJuUkhUzk", defaults())).allowed, true);
});

test("YouTube settings migrate without changing category choices and validate exact exceptions", () => {
  const stored = { ...defaults(), version: 6, focus: "Keep this task", categories: { ...defaults().categories, youtube: false } };
  delete stored.youtubeMode; delete stored.youtubeScope; delete stored.youtubeApprovedVideos;
  const migrated = readSettings(stored);
  assert.equal(migrated.categories.youtube, false);
  assert.equal(migrated.focus, stored.focus);
  assert.equal(migrated.youtubeMode, "work");
  const customized = { ...migrated, youtubeMode: "block", youtubeScope: "developer", youtubeApprovedVideos: [] };
  assert.deepEqual(readSettings(customized), customized);
  assert.throws(() => validateSettings({ ...defaults(), youtubeMode: "anything" }), /mode/);
  assert.throws(() => validateSettings({ ...defaults(), youtubeApprovedVideos: ["invalid"] }), /YouTube/);
  assert.throws(() => validateSettings({ ...defaults(), youtubeApprovedVideos: Array(101).fill("U9mJuUkhUzk") }), /100/);
});

test("video entry exceptions exist only in work mode and only for granted YouTube domains", () => {
  const getURL = (path) => `safari-web-extension://test/${path}`;
  const work = buildRules(["youtube.com", "youtu.be", "cnn.com"], getURL, defaults());
  assert.equal(work.length, 7);
  const watchRule = work.find((rule) => rule.id === 100001);
  assert.equal(watchRule.action.type, "allow");
  assert.equal(watchRule.condition.urlFilter, "||youtube.com/watch?");
  assert.deepEqual(watchRule.condition.requestDomains, ["youtube.com"]);
  // The compact navigation exception delegates strict ID validation to the
  // worker; malformed watch URLs stay hidden and are redirected by that check.
  assert.equal(youtubeVideo("https://www.youtube.com/watch?v=U9mJuUkhUzk1"), null);
  assert.equal(buildRules(["youtube.com", "youtu.be"], getURL, { ...defaults(), youtubeMode: "block" }).length, 2);
  assert.equal(buildRules(["cnn.com"], getURL, defaults()).length, 1);
});
