import { youtubeVideo } from "./youtube.js";

export const FEEDBACK_PREFIX = "youtube-feedback:";
export const OVERRIDE_PREFIX = "youtube-override:";
export const FEEDBACK_LIMIT = 500;
export const FEEDBACK_REASONS = Object.freeze(["unspecified", "work-session", "tutorial", "launch", "news", "entertainment", "podcast", "shorts", "not-for-work"]);
const ID = /^[A-Za-z0-9_-]{11}$/;
const clipped = (value, limit) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit) : "";

// Only explicit reports are durable. Unreported classification contexts stay in memory.
export function createFeedbackStore(storage, { now = () => Date.now(), version = "unknown" } = {}) {
  let queue = Promise.resolve();
  const serial = (work) => {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  };
  const list = async () => Object.entries(await storage.get(null))
    .filter(([key, value]) => key.startsWith(FEEDBACK_PREFIX) && value?.schemaVersion === 1)
    .map(([, value]) => value).sort((a, b) => b.updatedAt - a.updatedAt);
  const getOverride = async (videoId) => {
    if (!ID.test(videoId || "")) return null;
    const value = (await storage.get(OVERRIDE_PREFIX + videoId))[OVERRIDE_PREFIX + videoId];
    return value && ["allow", "block"].includes(value.action) ? value : null;
  };
  return {
    list,
    getOverride,
    save: (context, input) => serial(async () => {
      if (!context?.id || !ID.test(context.videoId || "") || !["allow", "block"].includes(context.action)) throw new Error("Check this video again before reporting it.");
      if (!["correct", "incorrect"].includes(input.verdict) || typeof input.apply !== "boolean" || !FEEDBACK_REASONS.includes(input.reason ?? "unspecified")) throw new Error("Choose a feedback option.");
      const correctedAction = input.verdict === "correct" ? context.action : context.action === "allow" ? "block" : "allow";
      if (input.apply && (input.verdict !== "incorrect" || (correctedAction === "allow" && (context.strictShort || input.reason === "shorts")))) throw new Error("Shorts and reels cannot be allowed. You can still report a detection mistake.");
      const key = FEEDBACK_PREFIX + context.id;
      const existing = (await storage.get(key))[key];
      if (existing) return existing; // Duplicate clicks cannot create duplicate examples or overrides.
      if ((await list()).length >= FEEDBACK_LIMIT) throw new Error("Your feedback list is full. Export it and remove old reports in Feedback.");
      const priorOverride = await getOverride(context.videoId);
      const report = {
        schemaVersion: 1, id: context.id, createdAt: now(), updatedAt: now(), extensionVersion: version,
        videoId: context.videoId, videoURL: youtubeVideo(`https://www.youtube.com/watch?v=${context.videoId}`).url,
        title: clipped(context.metadata?.title, 500), channel: clipped(context.metadata?.channel, 200),
        originalDecision: { action: context.action, reason: context.reason, source: context.source, model: context.model ?? null, policyVersion: context.policyVersion },
        verdict: input.verdict, correctedAction, reason: input.reason ?? "unspecified", note: clipped(input.note, 500),
        evidence: "explicit_user_feedback_not_independently_verified", formatSignal: context.strictShort ? "short_or_reel_detected" : "unknown",
        appliedOverride: input.apply ? correctedAction : null, priorOverride,
      };
      const values = { [key]: report };
      if (input.apply) values[OVERRIDE_PREFIX + context.videoId] = { action: correctedAction, reportId: context.id, updatedAt: report.updatedAt, strictShort: context.strictShort || input.reason === "shorts" };
      await storage.set(values);
      return report;
    }),
    remove: (id) => serial(async () => {
      if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new Error("Choose a saved report.");
      const key = FEEDBACK_PREFIX + id;
      const report = (await storage.get(key))[key];
      if (!report) return;
      const current = await getOverride(report.videoId);
      if (current?.reportId === id) {
        // An older report may already have been removed. Never resurrect its exception.
        const prior = report.priorOverride;
        const priorExists = prior?.reportId && (await storage.get(FEEDBACK_PREFIX + prior.reportId))[FEEDBACK_PREFIX + prior.reportId];
        if (priorExists) await storage.set({ [OVERRIDE_PREFIX + report.videoId]: prior });
        else await storage.remove(OVERRIDE_PREFIX + report.videoId);
      }
      await storage.remove(key);
    }),
  };
}

export function feedbackContextAllowed(context, sender, currentURL, extensionURL) {
  if (!context || sender.tab?.id !== context.tabId || sender.frameId !== 0) return false;
  const matches = (value) => {
    if (youtubeVideo(value)?.id === context.videoId) return true;
    try {
      const url = new URL(value), blocked = new URL(extensionURL);
      return url.protocol === blocked.protocol && url.host === blocked.host && url.pathname === blocked.pathname && url.searchParams.get("video") === context.videoId;
    } catch { return false; }
  };
  return matches(sender.url) && matches(currentURL);
}

// Check the browser's current tab independently of the message contents.
export async function currentFeedbackAllowed(api, context, sender) {
  if (!context || sender.id !== api.runtime.id || !Number.isInteger(sender.tab?.id) ||
      sender.tab.id !== context.tabId || sender.frameId !== 0 ||
      (sender.documentLifecycle && sender.documentLifecycle !== "active")) return false;
  const tab = await api.tabs.get(sender.tab.id).catch(() => null);
  if (!tab || tab.id !== context.tabId) return false;
  const blocked = api.runtime.getURL("blocked.html");
  const url = tab.pendingUrl || tab.url;
  if (url) return feedbackContextAllowed(context, sender, url, blocked);

  // Without broad tabs access, Chromium can omit the URL of our own reminder.
  // Only accept that exact extension document if the browser still lists it.
  if (!sender.documentId || !sender.url?.startsWith(blocked + "?") || !api.runtime.getContexts ||
      !feedbackContextAllowed(context, sender, sender.url, blocked)) return false;
  const documents = await api.runtime.getContexts({
    contextTypes: ["TAB"], tabIds: [tab.id], frameIds: [0], documentIds: [sender.documentId],
  }).catch(() => []);
  return documents.some(doc => doc.contextType === "TAB" && doc.tabId === tab.id && doc.frameId === 0 &&
    doc.documentId === sender.documentId && doc.documentUrl === sender.url);
}
