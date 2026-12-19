(() => {
  if (window.top !== window) return;
  const api = globalThis.browser ?? globalThis.chrome;
  const attribute = "data-stay-focused-youtube";
  const muted = new WeakMap();
  let generation = 0;
  let lastURL = "";
  let approvedURL = "";
  let state = "pending";
  let finished = false;
  let navigating = false;
  let gate;
  let gateText;
  let gateButton;
  let playerTimeout;
  let expiryTimeout;
  let queued = false;
  let feedbackHost;
  let currentDecision;
  let lastFormat = "";

  function formatHints() {
    const videoId = new URL(location.href).searchParams.get("v");
    const canonical = document.querySelector('link[rel="canonical"]')?.href || document.querySelector('meta[property="og:url"]')?.content;
    if (!videoId || !canonical) return {};
    try {
      const source = new URL(canonical);
      if (!/^(www\.|m\.)?youtube\.com$/.test(source.hostname)) return {};
      if (source.pathname === `/shorts/${videoId}`) return { isShort: true };
      if (source.searchParams.get("v") !== videoId) return {};
      const player = document.querySelector("#movie_player");
      if (player?.classList.contains("ad-showing")) return {};
      let duration = player?.querySelector("video")?.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        const value = document.querySelector('meta[itemprop="duration"]')?.content || "";
        const parts = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
        if (parts) duration = Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0);
      }
      if (Number.isFinite(duration) && duration > 0 && duration < 60) return { durationSeconds: duration };
    } catch { /* Unknown format is not evidence of a Short. */ }
    return {};
  }
  async function request(type, payload) {
    const response = await api.runtime.sendMessage({ type, ...payload });
    if (!response?.ok) throw new Error(response?.error || "Couldn’t save. Reload and try again.");
    return response.data;
  }
  function mountFeedback(player) {
    if (!currentDecision?.decisionId || !globalThis.StayFocusedFeedback) return;
    if (feedbackHost?.isConnected) return;
    const decisionURL = approvedURL;
    feedbackHost = globalThis.StayFocusedFeedback({ container: player, decision: currentDecision, compact: true,
      submit: payload => request("SUBMIT_YOUTUBE_FEEDBACK", payload),
      undo: id => request("UNDO_YOUTUBE_FEEDBACK", { id }),
      navigate: destination => { if (location.href === decisionURL) { hold(); navigating = true; location.replace(destination); } },
    });
  }

  function silence(video) {
    if (!muted.has(video)) muted.set(video, video.muted);
    video.muted = true;
    video.pause();
  }
  function restoreSound(video) {
    if (muted.has(video)) { video.muted = muted.get(video); muted.delete(video); }
  }
  function mediaCheck() {
    const player = document.querySelector("#movie_player");
    for (const video of document.querySelectorAll("video, audio")) {
      if (state === "off" || (state === "allowed" && !finished && location.href === approvedURL && player?.contains(video))) restoreSound(video);
      else silence(video);
    }
    if (state === "allowed" && player) {
      const hints = formatHints();
      if (Object.keys(hints).length && JSON.stringify(hints) !== lastFormat) { check(true); return; }
      clearTimeout(playerTimeout);
      gate?.remove();
      for (let parent = player.parentElement; parent; parent = parent.parentElement) parent.setAttribute("data-stay-focused-player-ancestor", "");
      const autoplay = player.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
      autoplay?.click();
      mountFeedback(player);
    }
  }
  function scheduleMediaCheck() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; mediaCheck(); });
  }
  function showGate(text, canReturn = false) {
    if (!document.documentElement) return;
    if (!gate) {
      gate = document.createElement("div");
      gate.id = "stay-focused-youtube-gate";
      gate.setAttribute("role", "status");
      gate.style.cssText = "position:fixed!important;inset:0!important;z-index:2147483647!important;visibility:visible!important;display:grid!important;place-items:center!important;background:#111713!important;color:#f5f3e9!important;";
      const shadow = gate.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = ':host{font:18px system-ui,sans-serif}section{text-align:center;padding:32px;max-width:520px}p{line-height:1.6}button{font:600 15px system-ui;padding:12px 20px;border:0;border-radius:8px;cursor:pointer;background:#e6edce;color:#183d2c}button[hidden]{display:none}';
      const section = document.createElement("section");
      gateText = document.createElement("p");
      gateButton = document.createElement("button");
      gateButton.textContent = "Back to work";
      gateButton.hidden = true;
      section.append(gateText, gateButton);
      shadow.append(style, section);
      gateButton.addEventListener("click", () => location.replace(api.runtime.getURL("blocked.html") + "?site=youtube.com"));
    }
    if (gateText.textContent !== text) gateText.textContent = text;
    gateButton.hidden = !canReturn;
    if (!gate.isConnected) document.documentElement.append(gate);
  }
  function setState(next) {
    state = next;
    document.documentElement?.setAttribute(attribute, next);
    if (next !== "allowed") { feedbackHost?.remove(); feedbackHost = null; }
    if (next === "off") {
      gate?.remove();
      document.querySelectorAll("[data-stay-focused-player-ancestor]").forEach((node) => node.removeAttribute("data-stay-focused-player-ancestor"));
    }
    mediaCheck();
  }
  function hold() {
    approvedURL = "";
    setState("pending");
    showGate(finished ? "Video finished. Get back to work." : "Checking this video…", finished);
  }
  function redirect(decision) {
    navigating = true;
    const destination = new URL(api.runtime.getURL("blocked.html"));
    destination.searchParams.set("site", "youtube.com");
    destination.searchParams.set("reason", decision.reason || "unapproved-video");
    if (/^[A-Za-z0-9_-]{11}$/.test(decision.videoId || "")) destination.searchParams.set("video", decision.videoId);
    location.replace(destination.href);
  }
  async function check(force = false) {
    if (navigating) return;
    const url = location.href;
    if (!force && lastURL === url) return;
    clearTimeout(playerTimeout);
    clearTimeout(expiryTimeout);
    lastURL = url;
    const token = ++generation;
    hold();
    try {
      const hints = formatHints(); lastFormat = JSON.stringify(hints);
      const response = await api.runtime.sendMessage({ type: "CHECK_YOUTUBE", url, formatHints: hints });
      if (token !== generation || url !== location.href) return;
      if (!response?.ok) throw new Error("No extension response");
      const decision = response.data;
      if (!decision.enabled) {
        finished = false;
        setState("off");
        if (Number.isSafeInteger(decision.resumeAt) && decision.resumeAt > Date.now()) {
          expiryTimeout = setTimeout(() => check(true), Math.min(decision.resumeAt - Date.now(), 2147483647));
        }
        return;
      }
      if (finished) return;
      if (decision.canonicalURL) { navigating = true; location.replace(decision.canonicalURL); return; }
      if (!decision.allowed) { redirect(decision); return; }
      currentDecision = decision;
      approvedURL = url;
      setState("allowed");
      if (!document.querySelector("#movie_player")) {
        showGate("Loading the video player…");
        playerTimeout = setTimeout(() => {
          if (token === generation && !document.querySelector("#movie_player")) {
            setState("pending");
            showGate("Couldn’t load the video player. Reload to try again.", true);
          }
        }, 15000);
      }
    } catch {
      if (token === generation) showGate("Couldn’t check this video. Reload to try again.", true);
    }
  }

  document.addEventListener("play", (event) => {
    const media = event.target;
    if (!(media instanceof HTMLMediaElement)) return;
    if (state === "off") return;
    if (state !== "allowed" || finished || location.href !== approvedURL || !document.querySelector("#movie_player")?.contains(media) || Object.keys(formatHints()).length) silence(media);
  }, true);
  document.addEventListener("loadedmetadata", () => { if (state !== "off" && Object.keys(formatHints()).length) check(true); }, true);
  document.addEventListener("ended", (event) => {
    const player = document.querySelector("#movie_player");
    if (state !== "allowed" || !player?.contains(event.target) || player.classList.contains("ad-showing")) return;
    finished = true;
    generation++;
    hold();
  }, true);
  document.addEventListener("yt-navigate-start", () => {
    if (state === "off") return;
    generation++;
    hold();
  }, true);
  document.addEventListener("yt-navigate-finish", () => check(true), true);
  window.addEventListener("popstate", () => check(true));
  window.addEventListener("pageshow", () => check(true));
  api.runtime.onMessage.addListener((message, sender) => {
    if (sender.id === api.runtime.id && message?.type === "REFRESH_YOUTUBE_POLICY") check(true);
  });
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) check(true);
  });
  new MutationObserver(scheduleMediaCheck).observe(document, { childList: true, subtree: true });
  setInterval(() => {
    if (lastURL !== location.href) check();
    else scheduleMediaCheck();
  }, 300);
  if (document.documentElement) check(true);
  else document.addEventListener("DOMContentLoaded", () => check(true), { once: true });
})();
