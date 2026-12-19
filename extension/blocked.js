import { api, send, showMessage } from "./lib/platform.js";
import { siteName } from "./lib/settings.js";

const message = document.querySelector("#message");
const site = new URLSearchParams(location.search).get("site");
const isDomain = site && /^[a-z\d.-]{1,253}$/.test(site);
if (isDomain) document.querySelector("#blocked-site").textContent = `Site: ${siteName(site)}`;
const reason = new URLSearchParams(location.search).get("reason");
const video = new URLSearchParams(location.search).get("video");
if (/^[A-Za-z0-9_-]{11}$/.test(video || "")) document.body.classList.add("has-video-feedback");
if (["unverified-video", "unapproved-video", "entertainment-video", "youtube-blocked"].includes(reason)) {
  const note = document.createElement("p");
  note.className = "field-help";
  note.textContent = reason === "unverified-video" ? "This video could not be checked. Tell us if blocking it was a mistake." : "This video is outside your work-video list. Tell us if that decision was wrong.";
  if (/^[A-Za-z0-9_-]{11}$/.test(video || "")) note.append(document.createElement("br"), `Video: https://www.youtube.com/watch?v=${video}`);
  document.querySelector(".reminder-main").append(note);
}

async function load() {
  try {
    const state = await send("GET_STATE");
    document.querySelector("#reminder").textContent = state.settings.reminder;
    document.querySelector("#current-focus").textContent = state.settings.focus || "No task set.";
    document.querySelector("#edit-focus").textContent = state.settings.focus ? "Edit task" : "Set task";
    const active = state.activeDomains.includes(site);
    document.querySelector("#work-news").hidden = !state.settings.mediaDomains.includes(site);
    document.querySelector("#protection-label").textContent = active ? "Site blocked" : "Work reminder";
  } catch (error) { showMessage(message, error.message, true); }
}

document.querySelector("#back-to-work").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await send("BACK_TO_WORK"); }
  catch (error) { showMessage(message, error.message, true); button.disabled = false; }
});
document.querySelector("#edit-focus").addEventListener("click", async () => {
  try { await send("OPEN_SETTINGS"); } catch (error) { showMessage(message, error.message, true); }
});
document.querySelector("#work-news").addEventListener("click", async () => {
  try { await send("OPEN_WORK_NEWS", { site }); }
  catch (error) { showMessage(message, error.message, true); }
});
api?.storage?.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) load();
});
load();

async function loadFeedback() {
  if (!/^[A-Za-z0-9_-]{11}$/.test(video || "")) return;
  document.querySelector("#feedback-reports-link").hidden = false;
  try {
    const decision = await send("GET_YOUTUBE_FEEDBACK_CONTEXT");
    const container = document.querySelector("#video-feedback"); container.replaceChildren();
    globalThis.StayFocusedFeedback({ container, decision,
      submit: payload => send("SUBMIT_YOUTUBE_FEEDBACK", payload),
      undo: async id => { await send("UNDO_YOUTUBE_FEEDBACK", { id }); await loadFeedback(); },
      navigate: destination => location.replace(destination),
    });
  } catch (error) { showMessage(message, error.message, true); }
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", loadFeedback, { once: true });
else loadFeedback();
