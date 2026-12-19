import { api, send, showMessage } from "./lib/platform.js";
import { activeMediaAllowances, parseNewsLink, siteName } from "./lib/settings.js";

const input = document.querySelector("#work-link");
const button = document.querySelector("#allow-and-open");
const message = document.querySelector("#message");
let state;
let expiryTimer;
document.querySelector("#extension-version").textContent = `Stay Focused · v${api.runtime.getManifest().version}`;

function preview() {
  const help = document.querySelector("#site-preview");
  if (!input.value.trim()) {
    help.textContent = "Works with SiliconANGLE, TechCrunch, VentureBeat, and other sites on your media list.";
    return;
  }
  try {
    const target = parseNewsLink(input.value, state.settings.mediaDomains);
    help.textContent = `${siteName(target.domain)} (${target.domain}) and its subdomains will be allowed until midnight.`;
  } catch (error) { help.textContent = error.message; }
}

function render(next) {
  state = next;
  input.disabled = false;
  button.disabled = false;
  const entries = activeMediaAllowances(state.settings);
  document.querySelector("#no-allowed-sites").hidden = entries.length > 0;
  const list = document.querySelector("#allowed-sites");
  list.replaceChildren();
  for (const [domain] of entries) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = siteName(domain);
    const detail = document.createElement("span");
    detail.className = "site-detail";
    detail.textContent = `${domain} · until midnight`;
    label.append(name, detail);
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.textContent = "Block now";
    cancel.setAttribute("aria-label", `Block ${siteName(domain)} now`);
    cancel.addEventListener("click", async () => {
      cancel.disabled = true;
      try {
        render(await send("SET_MEDIA_SITE_TODAY", { site: domain, allow: false }));
        showMessage(message, `${siteName(domain)} is blocked again.`);
      } catch (error) { showMessage(message, error.message, true); cancel.disabled = false; }
    });
    row.append(label, cancel);
    list.append(row);
  }
  clearTimeout(expiryTimer);
  if (entries.length) {
    expiryTimer = setTimeout(refresh, Math.min(Math.max(0, Math.min(...entries.map(([, until]) => until)) - Date.now()) + 50, 2147483647));
  }
  preview();
}

async function refresh() {
  try { render(await send("GET_STATE")); }
  catch (error) { showMessage(message, error.message, true); }
}

input.addEventListener("input", () => {
  showMessage(message, "");
  preview();
});
document.querySelector("#work-news-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  try {
    const target = parseNewsLink(input.value, state.settings.mediaDomains);
    render(await send("SET_MEDIA_SITE_TODAY", { site: input.value, allow: true }));
    showMessage(message, `${siteName(target.domain)} is allowed until midnight. Opening your link…`);
    try {
      await api.tabs.create({ url: target.url });
      showMessage(message, `${siteName(target.domain)} is allowed until midnight. Your link is open in a new tab.`);
    }
    catch { showMessage(message, `${siteName(target.domain)} is allowed until midnight. Open your article link again.`); }
  } catch (error) { showMessage(message, error.message, true); }
  finally { button.disabled = false; }
});

api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) refresh();
});
await refresh();
const site = new URLSearchParams(location.search).get("site");
if (site && state?.settings.mediaDomains.includes(site)) { input.value = site; preview(); }
input.focus();
