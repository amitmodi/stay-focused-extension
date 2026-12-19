import { api, send, showMessage } from "./lib/platform.js";
import { CATEGORY_DOMAINS, CATEGORY_KEYS, EDITABLE_CATEGORIES, linkedInAllowedToday, temporarilyAllowed, activeMediaAllowances } from "./lib/settings.js";

const message = document.querySelector("#message");
const focusMessage = document.querySelector("#focus-message");
const focus = document.querySelector("#focus");
const saveButton = document.querySelector("#save-focus");
const linkedinButton = document.querySelector("#linkedin-today");
const youtubeButton = document.querySelector("#youtube-today");
let linkedinTemporarilyAllowed = false;
let youtubeTemporarilyAllowed = false;
document.querySelector("#extension-version").textContent = `Local settings · v${api.runtime.getManifest().version}`;
function render(state) {
  focus.value = state.settings.focus;
  focus.disabled = false;
  saveButton.disabled = false;
  const active = state.activeDomains.length > 0;
  const missing = state.missingDomains.length > 0;
  document.querySelector("#status-label").textContent = missing ? "Access needed" : active ? "Blocking is on" : "Blocking is off";
  document.querySelector("#status").classList.toggle("inactive", !active);
  document.querySelector("#status").classList.toggle("warning", missing);
  document.querySelector("#summary").textContent = active ? "Blocked sites show your work reminder." : "Turn on a category in Settings to start blocking sites.";
  for (const key of CATEGORY_KEYS) {
    const domains = state.settings[`${key}Domains`] ?? CATEGORY_DOMAINS[key];
    const enabled = state.settings.categories[key] && domains.length > 0;
    const needsAccess = enabled && domains.some((domain) => state.missingDomains.includes(domain));
    const element = document.querySelector(`#${key}-state`);
    element.textContent = needsAccess ? "Access needed" : enabled ? "Blocked" : "Off";
    element.classList.toggle("off", !enabled || needsAccess);
    if (key === "youtube" && enabled && !needsAccess && state.settings.youtubeMode === "work") element.textContent = "Work videos";
  }
  linkedinTemporarilyAllowed = linkedInAllowedToday(state.settings);
  linkedinButton.disabled = false;
  linkedinButton.textContent = linkedinTemporarilyAllowed ? "Block LinkedIn now" : "Allow LinkedIn today";
  document.querySelector("#linkedin-description").textContent = linkedinTemporarilyAllowed ? "Blocking resumes at midnight" : "linkedin.com";
  if (linkedinTemporarilyAllowed) {
    document.querySelector("#linkedin-state").textContent = "Allowed today";
    document.querySelector("#linkedin-state").classList.add("off");
  }
  document.querySelector("#youtube-description").textContent = state.settings.youtubeMode === "work" ? "Approved videos · player only" : "All videos and Shorts";
  youtubeTemporarilyAllowed = temporarilyAllowed(state.settings, "youtube");
  youtubeButton.disabled = false;
  youtubeButton.textContent = youtubeTemporarilyAllowed ? "Restore YouTube filter now" : "Allow YouTube today";
  if (youtubeTemporarilyAllowed) {
    document.querySelector("#youtube-description").textContent = "Full access until midnight";
    document.querySelector("#youtube-state").textContent = "Allowed today";
    document.querySelector("#youtube-state").classList.add("off");
  }
  for (const key of EDITABLE_CATEGORIES) {
    const count = state.settings[`${key}Domains`].length;
    document.querySelector(`#${key}-description`).textContent = `${count} ${count === 1 ? "domain" : "domains"} on your list`;
  }
  document.querySelector("#media-today").disabled = false;
  const allowedMediaCount = activeMediaAllowances(state.settings).length;
  if (allowedMediaCount) {
    document.querySelector("#media-state").textContent = `${allowedMediaCount} allowed`;
    document.querySelector("#media-state").classList.add("off");
  }
  if (missing) showMessage(message, "Open Settings and save to restore site access.", true);
}
document.querySelector("#media-today").addEventListener("click", async () => {
  try { await send("OPEN_WORK_NEWS"); window.close(); }
  catch (error) { showMessage(message, error.message, true); }
});
linkedinButton.addEventListener("click", async () => {
  linkedinButton.disabled = true;
  try {
    render(await send("SET_LINKEDIN_TODAY", { allow: !linkedinTemporarilyAllowed }));
    showMessage(message, linkedinTemporarilyAllowed ? "LinkedIn allowed until midnight. Open LinkedIn again." : "LinkedIn is blocked again.");
  } catch (error) { showMessage(message, error.message, true); }
  finally { linkedinButton.disabled = false; }
});
youtubeButton.addEventListener("click", async () => {
  youtubeButton.disabled = true;
  try {
    render(await send("SET_YOUTUBE_TODAY", { allow: !youtubeTemporarilyAllowed }));
    showMessage(message, youtubeTemporarilyAllowed ? "YouTube allowed until midnight." : "Your YouTube filter is back on.");
    if (youtubeTemporarilyAllowed) {
      try { await api.tabs.create({ url: "https://www.youtube.com/" }); }
      catch { showMessage(message, "YouTube allowed until midnight. Open YouTube again."); }
    }
  } catch (error) { showMessage(message, error.message, true); }
  finally { youtubeButton.disabled = false; }
});
document.querySelector("#focus-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  saveButton.disabled = true;
  const value = focus.value;
  try {
    const latest = await send("GET_STATE");
    render(await send("SAVE_SETTINGS", { settings: { ...latest.settings, focus: value } }));
    showMessage(focusMessage, value.trim() ? "Task saved." : "Task cleared.");
  } catch (error) { showMessage(focusMessage, error.message, true); }
  finally { saveButton.disabled = false; }
});
document.querySelector("#settings").addEventListener("click", async () => {
  try { await send("OPEN_SETTINGS"); window.close(); } catch (error) { showMessage(message, error.message, true); }
});
send("GET_STATE").then(render).catch((error) => {
  document.querySelector("#status-label").textContent = "Needs attention";
  document.querySelector("#status").classList.add("warning");
  showMessage(message, error.message, true);
});
