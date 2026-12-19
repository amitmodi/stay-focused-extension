import test from "node:test";
import assert from "node:assert/strict";
import { createFeedbackStore, feedbackContextAllowed, currentFeedbackAllowed, FEEDBACK_PREFIX, OVERRIDE_PREFIX } from "../extension/lib/feedback.js";
import { shortsSignal } from "../extension/lib/youtube.js";

function memory() {
  const data = {};
  return { data, get: async key => structuredClone(key === null ? data : { [key]: data[key] }),
    set: async values => { Object.assign(data, structuredClone(values)); }, remove: async key => { delete data[key]; } };
}
const context = (id = "decision-1", action = "block") => ({ id, tabId: 3, videoId: "videoId0001", action, reason: "unapproved-video", source: "local-rules", policyVersion: "youtube-title-rules-v1", metadata: { title: "An AI session", channel: "A technical source" }, strictShort: false });

test("good feedback records a judgment without changing access; duplicate clicks save once", async () => {
  const storage = memory(), store = createFeedbackStore(storage, { now: () => 100, version: "test" });
  await Promise.all([store.save(context(), { verdict: "correct", apply: false }), store.save(context(), { verdict: "correct", apply: false })]);
  const rows = await store.list(); assert.equal(rows.length, 1);
  assert.equal(rows[0].originalDecision.source, "local-rules"); assert.equal(rows[0].originalDecision.model, null);
  assert.equal(rows[0].videoURL, "https://www.youtube.com/watch?v=videoId0001");
  assert.equal(rows[0].correctedAction, "block"); assert.equal(await store.getOverride("videoId0001"), null);
  assert.equal(rows[0].evidence, "explicit_user_feedback_not_independently_verified");
});

test("both correction directions apply only to the reported video and undo restores the earlier choice", async () => {
  const storage = memory(), store = createFeedbackStore(storage);
  await store.save(context(), { verdict: "incorrect", apply: true, reason: "work-session" });
  assert.equal((await store.getOverride("videoId0001")).action, "allow");
  assert.equal(await store.getOverride("videoId0002"), null);
  await store.save(context("decision-2", "allow"), { verdict: "incorrect", apply: true, reason: "entertainment" });
  assert.equal((await store.getOverride("videoId0001")).action, "block");
  assert.equal((await store.list()).length, 2);
  await store.remove("decision-2"); assert.equal((await store.getOverride("videoId0001")).action, "allow");
  await store.remove("decision-1"); assert.equal(await store.getOverride("videoId0001"), null);
});

test("undo never resurrects a report the user has removed", async () => {
  const store = createFeedbackStore(memory());
  await store.save(context(), { verdict: "incorrect", apply: true });
  await store.save(context("decision-2", "allow"), { verdict: "incorrect", apply: true });
  await store.remove("decision-1"); await store.remove("decision-2");
  assert.equal(await store.getOverride("videoId0001"), null);
});

test("Shorts cannot be allowed through corrections, but detection mistakes can still be reported", async () => {
  const store = createFeedbackStore(memory());
  await assert.rejects(store.save({ ...context(), strictShort: true }, { verdict: "incorrect", apply: true }), /Shorts/);
  await store.save({ ...context(), strictShort: true }, { verdict: "incorrect", apply: false });
  assert.equal(await store.getOverride("videoId0001"), null);
  assert.equal((await store.list())[0].formatSignal, "short_or_reel_detected");
  await store.save(context("short-report", "allow"), { verdict: "incorrect", apply: true, reason: "shorts" });
  assert.equal((await store.getOverride("videoId0001")).strictShort, true);
});

test("reports are bounded, reject invalid fields, and fail without pretending to apply an exception", async () => {
  const storage = memory(), store = createFeedbackStore(storage);
  await assert.rejects(store.save(context(), { verdict: "correct", apply: "yes" }), /option/);
  await assert.rejects(store.save(context(), { verdict: "incorrect", apply: true, reason: "made-up" }), /option/);
  storage.set = async () => { throw new Error("Storage full"); };
  await assert.rejects(store.save(context(), { verdict: "incorrect", apply: true }), /Storage full/);
  assert.deepEqual(storage.data, {});
  storage.data[OVERRIDE_PREFIX + "bad"] = { action: "open-everything" };
  for (let i = 0; i < 500; i++) storage.data[FEEDBACK_PREFIX + i] = { schemaVersion: 1, updatedAt: i };
  await assert.rejects(store.save(context(), { verdict: "correct", apply: false }), /list is full/);
});

test("feedback must belong to the same top-level video tab or its exact reminder", () => {
  const blocked = "chrome-extension://test/blocked.html", watch = "https://www.youtube.com/watch?v=videoId0001";
  const sender = { tab: { id: 3 }, frameId: 0, url: watch };
  assert.equal(feedbackContextAllowed(context(), sender, watch, blocked), true);
  assert.equal(feedbackContextAllowed(context(), { ...sender, frameId: 1 }, watch, blocked), false);
  assert.equal(feedbackContextAllowed(context(), { ...sender, tab: { id: 4 } }, watch, blocked), false);
  assert.equal(feedbackContextAllowed(context(), sender, "https://youtube.com/watch?v=videoId0002", blocked), false);
  const reminder = blocked + "?site=youtube.com&video=videoId0001";
  assert.equal(feedbackContextAllowed(context(), { ...sender, url: reminder }, reminder, blocked), true);
  assert.equal(feedbackContextAllowed(context(), { ...sender, url: "https://evil.test/blocked.html?video=videoId0001" }, watch, blocked), false);
});

test("a hidden tab URL requires a live top-level reminder for this document and video", async () => {
  const blocked = "chrome-extension://test/blocked.html";
  const reminder = blocked + "?site=youtube.com&video=videoId0001";
  const sender = { id: "test", tab: { id: 3 }, frameId: 0, url: reminder, documentId: "document-1" };
  const live = { contextType: "TAB", tabId: 3, frameId: 0, documentId: sender.documentId, documentUrl: reminder };
  let tab = { id: 3 }, documents = [live];
  const api = {
    tabs: { get: async () => tab },
    runtime: { id: "test", getURL: () => blocked, getContexts: async () => documents },
  };
  const allowed = (changes = {}) => currentFeedbackAllowed(api, context(), { ...sender, ...changes });
  assert.equal(await allowed(), true);
  for (const change of [{ id: "other" }, { frameId: 1 }, { documentId: undefined }, { documentId: "other" },
    { documentLifecycle: "cached" }, { url: "https://www.youtube.com/watch?v=videoId0001" }]) {
    assert.equal(await allowed(change), false);
  }
  for (const change of [{ tabId: 4 }, { frameId: 1 }, { documentUrl: reminder + "x" }]) {
    documents = [{ ...live, ...change }];
    assert.equal(await allowed(), false);
  }
  documents = [];
  assert.equal(await allowed(), false);
  documents = [live];
  tab = { id: 3, pendingUrl: "https://youtube.com/watch?v=videoId0002" };
  assert.equal(await allowed(), false);
  tab = { id: 3, url: blocked + "?video=videoId0002" };
  assert.equal(await allowed(), false);
  tab = null;
  assert.equal(await allowed(), false);
  delete api.runtime.getContexts;
  tab = { id: 3 };
  assert.equal(await allowed(), false);
  tab.url = reminder;
  assert.equal(await allowed({ documentId: undefined }), true, "A visible URL also works without the Chrome API");
});

test("Shorts guard preserves the under-one-minute boundary and does not infer regular format", () => {
  assert.equal(shortsSignal({ title: "Useful AI #Shorts" }), true);
  assert.equal(shortsSignal(null, { isShort: true }), true);
  assert.equal(shortsSignal(null, { durationSeconds: 59.9 }), true);
  for (const durationSeconds of [0, -1, 60, 300, Infinity, NaN, undefined]) assert.equal(shortsSignal(null, { durationSeconds }), false);
});
