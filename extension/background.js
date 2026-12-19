import { api, updateToolbar } from "./lib/platform.js";
import { createController, TEMPORARY_ACCESS_ALARM } from "./lib/controller.js";
import { matchBlockedDomain, temporarilyAllowed } from "./lib/settings.js";
import { youtubeVideo, isYouTubePage, createYouTubeChecker, shortsSignal } from "./lib/youtube.js";
import { createFeedbackStore, currentFeedbackAllowed, OVERRIDE_PREFIX } from "./lib/feedback.js";

const controller = createController(api);
const enforcing = new Set();
const checkYouTube = createYouTubeChecker();
const feedback = createFeedbackStore(api.storage.local, { version: api.runtime.getManifest().version });
const decisions = new Map();
const detectedShorts = new Set();

async function videoDecision(videoId, settings, tabId, hints = {}) {
  const base = await checkYouTube(videoId, settings);
  const override = await feedback.getOverride(videoId);
  if (shortsSignal(base.metadata, hints)) {
    if (detectedShorts.size >= 200) detectedShorts.delete(detectedShorts.values().next().value);
    detectedShorts.add(videoId);
  }
  const strictShort = detectedShorts.has(videoId) || !!override?.strictShort;
  const decision = strictShort ? { allowed: false, reason: "shorts-video", source: "format-guard" }
    : override ? { allowed: override.action === "allow", reason: override.action === "allow" ? "feedback-allow" : "feedback-block", source: "user-override" }
    : { ...base, source: "local-rules" };
  const context = { id: crypto.randomUUID(), tabId, videoId, action: decision.allowed ? "allow" : "block", reason: decision.reason,
    source: decision.source, policyVersion: "youtube-title-rules-v1", metadata: base.metadata ?? null, strictShort };
  // Retain only the current decision for each tab. No browsing log is persisted.
  decisions.set(tabId, context);
  return { ...decision, metadata: context.metadata, strictShort, enabled: true, videoId, decisionId: context.id, overrideReportId: override?.reportId ?? null };
}

async function submitFeedback(message, sender) {
  const context = decisions.get(sender.tab?.id);
  if (context?.id !== message.decisionId || !await currentFeedbackAllowed(api, context, sender)) {
    throw new Error("This video changed. Reload it before reporting a decision.");
  }
  const { settings } = await controller.getState();
  if (message.apply && (settings.youtubeMode !== "work" || !settings.categories.youtube || temporarilyAllowed(settings, "youtube"))) {
    throw new Error("Turn on the YouTube work-video filter before making an individual exception.");
  }
  if (!context.metadata) {
    const metadataCheck = await checkYouTube(context.videoId, { ...settings, youtubeApprovedVideos: [] });
    context.metadata = metadataCheck.metadata ?? null;
    if (shortsSignal(context.metadata)) detectedShorts.add(context.videoId);
  }
  const report = await feedback.save({ ...context, strictShort: context.strictShort || detectedShorts.has(context.videoId) }, message);
  let navigate;
  if (report.appliedOverride === "allow") navigate = `https://www.youtube.com/watch?v=${context.videoId}`;
  if (report.appliedOverride === "block") navigate = `${api.runtime.getURL("blocked.html")}?site=youtube.com&video=${context.videoId}&reason=feedback-block&report=${report.id}`;
  return { report, navigate };
}

async function reportError(error) {
  console.error("Stay Focused:", error);
  await updateToolbar(api, { text: "!", color: "#985b25", title: "Stay Focused needs attention. Open settings." });
}

async function enforceTab(tabId) {
  if (!Number.isInteger(tabId) || enforcing.has(tabId)) return;
  enforcing.add(tabId);
  try {
    const state = await controller.getState();
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    const domain = matchBlockedDomain(tab.pendingUrl || tab.url, state.activeDomains);
    const video = youtubeVideo(tab.pendingUrl || tab.url);
    if (["youtube.com", "youtu.be"].includes(domain) && state.settings.youtubeMode === "work" &&
        state.activeDomains.includes("youtube.com") && video) return;
    if (domain) {
      await api.tabs.update(tabId, { url: `${api.runtime.getURL("blocked.html")}?site=${encodeURIComponent(domain)}` })
        .catch(() => {}); // A tab may close while the browser processes the event.
    }
  } finally { enforcing.delete(tabId); }
}

async function enforceOpenTabs() {
  await controller.getState();
  const tabs = await api.tabs.query({});
  await Promise.all(tabs.map((tab) => enforceTab(tab.id)));
  // Recheck players already open at midnight even when work mode permits the URL.
  await Promise.all(tabs.filter((tab) => isYouTubePage(tab.pendingUrl || tab.url)).map((tab) =>
    api.tabs.sendMessage(tab.id, { type: "REFRESH_YOUTUBE_POLICY" }).catch(() => {})));
}

async function returnToWork(sender) {
  if (!sender.tab?.id || !sender.url?.startsWith(api.runtime.getURL("blocked.html"))) {
    throw new Error("Use Back to work from a reminder tab.");
  }
  const state = await controller.getState();
  const tabs = await api.tabs.query({ windowId: sender.tab.windowId });
  const candidates = tabs.filter((tab) => tab.id !== sender.tab.id &&
    !tab.url?.startsWith(api.runtime.getURL("")) &&
    !matchBlockedDomain(tab.pendingUrl || tab.url, state.activeDomains));
  candidates.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (candidates.length) await api.tabs.update(candidates[0].id, { active: true });
  else await api.tabs.create({ windowId: sender.tab.windowId });
  await api.tabs.remove(sender.tab.id);
}

api.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === "UNDO_YOUTUBE_FEEDBACK" && sender.id === api.runtime.id) {
    (async () => {
      const context = decisions.get(sender.tab?.id);
      if (!await currentFeedbackAllowed(api, context, sender)) throw new Error("Open the video again before undoing this report.");
      const override = await feedback.getOverride(context.videoId);
      if (message.id !== context.id && message.id !== override?.reportId) throw new Error("Use Feedback to manage older reports.");
      await feedback.remove(message.id); return true;
    })().then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === "SUBMIT_YOUTUBE_FEEDBACK" && sender.id === api.runtime.id) {
    submitFeedback(message, sender).then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === "CHECK_YOUTUBE" && sender.id === api.runtime.id && sender.frameId === 0 &&
      Number.isInteger(sender.tab?.id) && isYouTubePage(sender.url)) {
    (async () => {
      const state = await controller.getState();
      if (!state.settings.categories.youtube) return { enabled: false };
      if (temporarilyAllowed(state.settings, "youtube")) {
        return { enabled: false, resumeAt: state.settings.youtubeAllowedUntil };
      }
      const video = youtubeVideo(message.url);
      if (!video || !isYouTubePage(message.url) || state.settings.youtubeMode !== "work") return { enabled: true, allowed: false, reason: "youtube-blocked" };
      const tab = await api.tabs.get(sender.tab.id);
      if (youtubeVideo(tab.pendingUrl || tab.url)?.id !== video.id) return { enabled: true, allowed: false, reason: "unverified-video" };
      if (!state.activeDomains.includes("youtube.com")) return { enabled: true, allowed: false, reason: "unverified-video" };
      const url = new URL(message.url);
      if (url.hostname !== "www.youtube.com" || url.pathname !== "/watch") return { enabled: true, canonicalURL: video.url };
      return videoDecision(video.id, state.settings, sender.tab.id, message.formatHints);
    })().then((data) => respond({ ok: true, data }), () => respond({ ok: true, data: { enabled: true, allowed: false, reason: "unverified-video" } }));
    return true;
  }
  if (sender.id !== api.runtime.id || !sender.url?.startsWith(api.runtime.getURL(""))) return false;
  const operations = {
    GET_STATE: () => controller.getState(),
    GET_YOUTUBE_FEEDBACK_CONTEXT: async () => {
      const source = new URL(sender.url);
      if (source.pathname !== new URL(api.runtime.getURL("blocked.html")).pathname || sender.frameId !== 0) throw new Error("Open feedback from a video reminder.");
      const video = youtubeVideo(`https://www.youtube.com/watch?v=${source.searchParams.get("video")}`);
      if (!video || !Number.isInteger(sender.tab?.id)) throw new Error("This reminder has no individual video to report.");
      const state = await controller.getState();
      return videoDecision(video.id, state.settings, sender.tab.id, { isShort: source.searchParams.get("reason") === "shorts-video" });
    },
    GET_YOUTUBE_FEEDBACK: () => feedback.list(),
    REMOVE_YOUTUBE_FEEDBACK: async () => { await feedback.remove(message.id); return true; },
    OPEN_FEEDBACK: () => api.tabs.create({ url: api.runtime.getURL("feedback.html") }),
    SET_LINKEDIN_TODAY: async () => {
      const state = await controller.setLinkedInToday(message.allow);
      await enforceOpenTabs();
      return state;
    },
    SET_YOUTUBE_TODAY: async () => {
      const state = await controller.setYouTubeToday(message.allow);
      await enforceOpenTabs();
      return state;
    },
    SET_MEDIA_SITE_TODAY: async () => {
      const state = await controller.setMediaSiteToday(message.site, message.allow);
      await enforceOpenTabs();
      return state;
    },
    OPEN_WORK_NEWS: async () => {
      const state = await controller.getState();
      const site = state.settings.mediaDomains.includes(message.site) ? message.site : "";
      return api.tabs.create({ url: api.runtime.getURL("work-news.html") + (site ? `?site=${encodeURIComponent(site)}` : "") });
    },
    SAVE_SETTINGS: async () => {
      const state = await controller.save(message.settings);
      await enforceOpenTabs();
      return state;
    },
    OPEN_SETTINGS: () => api.runtime.openOptionsPage(),
    BACK_TO_WORK: () => returnToWork(sender),
  };
  if (!Object.hasOwn(operations, message?.type)) return false;
  Promise.resolve().then(operations[message.type]).then(
    (data) => respond({ ok: true, data }),
    (error) => respond({ ok: false, error: error.message }),
  );
  return true;
});

api.runtime.onInstalled.addListener(() => { enforceOpenTabs().catch(reportError); });
api.runtime.onStartup.addListener(() => { enforceOpenTabs().catch(reportError); });
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TEMPORARY_ACCESS_ALARM) enforceOpenTabs().catch(reportError);
});
// Recreate a lost timer whenever the service worker starts, including after reload.
controller.getState().catch(reportError);
// Normal and incognito contexts share local settings but run separate workers.
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    controller.refreshSettings().then(enforceOpenTabs).catch(reportError);
  }
  if (area === "local" && Object.keys(changes).some(key => key.startsWith(OVERRIDE_PREFIX))) enforceOpenTabs().catch(reportError);
});
api.tabs.onRemoved.addListener(tabId => decisions.delete(tabId));
api.tabs.onActivated.addListener(({ tabId }) => { enforceTab(tabId).catch(reportError); });
api.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url || change.status === "complete") enforceTab(tabId).catch(reportError);
});
api.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === api.windows.WINDOW_ID_NONE) return;
  api.tabs.query({ active: true, windowId }).then((tabs) => Promise.all(tabs.map((tab) => enforceTab(tab.id)))).catch(reportError);
});
for (const event of [api.permissions.onAdded, api.permissions.onRemoved]) {
  event.addListener(() => { controller.refreshAccess().then(enforceOpenTabs).catch(reportError); });
}
