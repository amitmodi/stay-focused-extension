import { api, send, showMessage } from "./lib/platform.js";
import { parseCustomDomain, validateSettings, blockedDomains, originPattern, addRecommendedMediaSites, MAX_DOMAINS_PER_CATEGORY, CATEGORY_KEYS, EDITABLE_CATEGORIES, temporarilyAllowed } from "./lib/settings.js";

const form = document.querySelector("#settings-form");
const fields = document.querySelector("#settings-fields");
const message = document.querySelector("#message");
const version = api?.runtime?.getManifest().version;
if (version) document.querySelector("#extension-version").textContent = `Stay Focused · v${version}`;
const domainLists = Object.fromEntries(EDITABLE_CATEGORIES.map((key) => [key, []]));
const editors = Object.fromEntries(EDITABLE_CATEGORIES.map((key) => [key, {
  input: document.querySelector(`#${key}-new-domain`),
  message: document.querySelector(`#${key}-domain-message`),
  list: document.querySelector(`#${key}-domain-list`),
  count: document.querySelector(`#${key}-count`),
  details: document.querySelector(`#${key}-editor`),
}]));
let dirty = false;
let linkedinAllowedUntil = 0;
let youtubeAllowedUntil = 0;
let mediaAllowedUntil = {};

function markDirty() {
  dirty = true;
  showMessage(message, "Unsaved changes");
}

function renderDomains(key) {
  const { list, input, count } = editors[key];
  count.textContent = `(${domainLists[key].length} domains)`;
  list.replaceChildren();
  for (const domain of domainLists[key]) {
    const item = document.createElement("li");
    item.className = "domain-chip";
    const label = document.createElement("span");
    label.textContent = domain;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-domain";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${domain}`);
    remove.addEventListener("click", () => {
      domainLists[key] = domainLists[key].filter((entry) => entry !== domain);
      renderDomains(key); markDirty(); input.focus();
    });
    item.append(label, remove);
    list.append(item);
  }
}

function addDomain(key) {
  const { input, message: domainMessage } = editors[key];
  try {
    const domain = parseCustomDomain(input.value);
    if (domainLists[key].includes(domain)) throw new Error("That site is already on your list.");
    if (domainLists[key].length >= MAX_DOMAINS_PER_CATEGORY) throw new Error(`You can add up to ${MAX_DOMAINS_PER_CATEGORY} ${key} sites.`);
    domainLists[key] = [...domainLists[key], domain].sort();
    input.value = "";
    renderDomains(key); markDirty();
    showMessage(domainMessage, `${domain} added. Save to apply.`);
    input.focus();
  } catch (error) { showMessage(domainMessage, error.message, true); }
}

function render(state) {
  linkedinAllowedUntil = state.settings.linkedinAllowedUntil;
  youtubeAllowedUntil = state.settings.youtubeAllowedUntil;
  mediaAllowedUntil = state.settings.mediaAllowedUntil ?? {};
  document.querySelector("#linkedin-description").textContent = linkedinAllowedUntil > Date.now()
    ? "Allowed today; blocking resumes at midnight" : "linkedin.com";
  document.querySelector("#youtube-description").textContent = temporarilyAllowed(state.settings, "youtube")
    ? "Full access today; your filter resumes at midnight" : "Work videos only, or block everything";
  document.querySelector("#focus").value = state.settings.focus;
  document.querySelector("#reminder").value = state.settings.reminder;
  document.querySelector("#youtube-mode").value = state.settings.youtubeMode;
  document.querySelector("#youtube-scope").value = state.settings.youtubeScope;
  document.querySelector("#youtube-approved-videos").value = state.settings.youtubeApprovedVideos.map((id) => `https://www.youtube.com/watch?v=${id}`).join("\n");
  for (const key of CATEGORY_KEYS) document.querySelector(`#${key}`).checked = state.settings.categories[key];
  for (const key of EDITABLE_CATEGORIES) {
    domainLists[key] = [...state.settings[`${key}Domains`]];
    renderDomains(key);
  }
  const missing = state.missingDomains.length > 0;
  const active = state.activeDomains.length > 0;
  document.querySelector("#status-label").textContent = missing ? "Site access needed" : active ? "Blocking is on" : "Blocking is off";
  document.querySelector("#status").classList.toggle("inactive", !active);
  document.querySelector("#status").classList.toggle("warning", missing);
  const note = document.querySelector("#permission-note");
  note.hidden = !missing;
  note.textContent = missing ? `Site access is missing for ${state.missingDomains.join(", ")}. Save your changes and allow access to restore blocking.` : "";
  fields.disabled = false;
}

for (const key of EDITABLE_CATEGORIES) {
  document.querySelector(`#${key}-add-domain`).addEventListener("click", () => addDomain(key));
  editors[key].input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); addDomain(key); }
  });
}
document.querySelector("#media-add-recommended").addEventListener("click", () => {
  try {
    const previousCount = domainLists.media.length;
    domainLists.media = addRecommendedMediaSites(domainLists.media);
    const added = domainLists.media.length - previousCount;
    renderDomains("media");
    if (added) markDirty();
    showMessage(editors.media.message, added ? `${added} recommended sites added. Save to apply.` : "All recommended media sites are already on your list.");
  } catch (error) { showMessage(editors.media.message, error.message, true); }
});
form.addEventListener("input", (event) => {
  if (!EDITABLE_CATEGORIES.some((key) => editors[key].input === event.target)) markDirty();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  for (const key of EDITABLE_CATEGORIES) {
    const { input, message: domainMessage, details } = editors[key];
    if (input.value.trim()) {
      details.open = true;
      showMessage(domainMessage, "Choose Add site first, or clear this field before saving.", true);
      input.focus();
      return;
    }
  }
  try {
    const settings = validateSettings({
      linkedinAllowedUntil,
      youtubeAllowedUntil,
      mediaAllowedUntil: Object.fromEntries(Object.entries(mediaAllowedUntil).filter(([domain]) => domainLists.media.includes(domain))),
      focus: document.querySelector("#focus").value,
      reminder: document.querySelector("#reminder").value,
      youtubeMode: document.querySelector("#youtube-mode").value,
      youtubeScope: document.querySelector("#youtube-scope").value,
      youtubeApprovedVideos: document.querySelector("#youtube-approved-videos").value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      categories: Object.fromEntries(CATEGORY_KEYS.map((key) => [key, document.querySelector(`#${key}`).checked])),
      ...Object.fromEntries(EDITABLE_CATEGORIES.map((key) => [`${key}Domains`, domainLists[key]])),
    });
    const origins = blockedDomains(settings).map(originPattern);
    // Request directly in the click handler, before any await loses the user gesture.
    const permission = origins.length ? api.permissions.request({ origins }) : Promise.resolve(true);
    fields.disabled = true;
    showMessage(message, "Saving…");
    if (!await permission) throw new Error("Site access was not allowed. Your saved settings are unchanged.");
    // Keep temporary passes created from another tab after this form was opened.
    const latest = await send("GET_STATE");
    const state = await send("SAVE_SETTINGS", { settings: { ...settings,
      linkedinAllowedUntil: latest.settings.linkedinAllowedUntil,
      youtubeAllowedUntil: latest.settings.youtubeAllowedUntil,
      mediaAllowedUntil: Object.fromEntries(Object.entries(latest.settings.mediaAllowedUntil ?? {}).filter(([domain]) => settings.mediaDomains.includes(domain))),
    } });
    dirty = false;
    render(state);
    for (const key of EDITABLE_CATEGORIES) showMessage(editors[key].message, "");
    showMessage(message, state.activeDomains.length ? "Saved. Blocking is on." : "Saved. Blocking is off.");
  } catch (error) { showMessage(message, error.message, true); }
  finally { fields.disabled = false; }
});

window.addEventListener("beforeunload", (event) => {
  if (dirty) { event.preventDefault(); event.returnValue = ""; }
});

send("GET_STATE").then(render).catch((error) => {
  document.querySelector("#status-label").textContent = "Needs attention";
  document.querySelector("#status").classList.add("warning");
  showMessage(document.querySelector("#load-error"), error.message, true);
});
