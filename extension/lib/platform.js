// Safari exposes browser; Chrome exposes chrome. Both use the same shared code.
export const api = globalThis.browser ?? globalThis.chrome;

export async function send(type, payload = {}) {
  if (!api?.runtime?.id) throw new Error("Enable Stay Focused in your browser to use these controls.");
  const response = await api.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) throw new Error(response?.error || "Couldn't reach Stay Focused. Reload the extension and try again.");
  return response.data;
}

// Toolbar styling is optional in WebExtension implementations. A missing method
// or synchronous rejection must never prevent rules or saved settings loading.
export async function updateToolbar(browser, { text, color, title }) {
  const action = browser.action;
  await Promise.allSettled([
    ["setBadgeText", { text }],
    ["setBadgeBackgroundColor", { color }],
    ["setTitle", { title }],
  ].map(([method, value]) => Promise.resolve().then(() => action?.[method]?.(value))));
}

export function showMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
  element.setAttribute("role", isError ? "alert" : "status");
}
