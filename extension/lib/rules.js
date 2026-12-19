import { excludedSubdomains } from "./settings.js";

export function buildRules(domains, getURL, settings) {
  const reminder = getURL("blocked.html");
  const safari = /^(?:safari-web-extension|webkit-extension):/.test(reminder);
  const rules = [...new Set(domains)].sort().map((domain, index) => ({
    id: index + 1,
    priority: domain.split(".").length,
    action: {
      type: "redirect",
      // Safari rejects extension origins in redirect.url and treats a query in
      // extensionPath as a literal filename. Its network redirects use the plain
      // reminder resource. Chrome retains the optional blocked-domain label.
      redirect: safari ? { extensionPath: "/blocked.html" } :
        { url: `${reminder}?site=${encodeURIComponent(domain)}` },
    },
    condition: {
      requestDomains: [domain], resourceTypes: ["main_frame"],
      ...(excludedSubdomains(domain).length ? { excludedRequestDomains: excludedSubdomains(domain) } : {}),
    },
  }));
  if (settings?.youtubeMode === "work") {
    // urlFilter works in both browsers without incompatible regex dialects or
    // Chrome's compiled-regex limit. Exact IDs are validated by the worker while
    // the content script keeps the page hidden. Other video paths are then
    // canonicalized to the desktop watch page by the worker/content script.
    const entries = [
      [100001, "youtube.com", "||youtube.com/watch?"],
      [100002, "youtube.com", "||youtube.com/live/"],
      [100003, "youtube.com", "||youtube.com/embed/"],
      [100004, "youtu.be", "||youtu.be/"],
    ];
    for (const [id, domain, urlFilter] of entries) {
      if (!domains.includes(domain)) continue;
      rules.push({ id, priority: 10000, action: { type: "allow" }, condition: {
        urlFilter, requestDomains: [domain], isUrlFilterCaseSensitive: true, resourceTypes: ["main_frame"],
      } });
    }
  }
  return rules;
}
