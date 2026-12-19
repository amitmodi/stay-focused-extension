import { STORAGE_KEY, readSettings, validateSettings, blockedDomains, originPattern, nextTemporaryExpiry, nextLocalMidnight, TEMPORARY_CATEGORIES, CATEGORY_DOMAINS, activeMediaAllowances, parseNewsLink, matchBlockedDomain, isSubdomainOf } from "./settings.js";
import { buildRules } from "./rules.js";
import { updateToolbar } from "./platform.js";

// Retain the v0.5.1 alarm name across updates; it covers every temporary pass.
export const TEMPORARY_ACCESS_ALARM = "stay-focused-linkedin-expiry";

export function createController(api, { now = () => Date.now() } = {}) {
  let queue = Promise.resolve();
  let initialized = false;
  let settings;
  let activeDomains = [];
  let missingDomains = [];
  let expiry = 0;

  function serialize(operation) {
    const next = queue.then(operation);
    queue = next.catch(() => {});
    return next;
  }

  async function accessFor(nextSettings) {
    const domains = blockedDomains(nextSettings, now());
    const granted = await Promise.all(domains.map((domain) => api.permissions.contains({ origins: [originPattern(domain)] })));
    return {
      active: domains.filter((_, index) => granted[index]),
      missing: domains.filter((_, index) => !granted[index]),
    };
  }

  async function replaceRules(domains, nextSettings) {
    const oldRules = await api.declarativeNetRequest.getDynamicRules();
    await api.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: oldRules.map(({ id }) => id),
      addRules: buildRules(domains, (path) => api.runtime.getURL(path), nextSettings),
    });
  }

  async function updateBadge() {
    const text = missingDomains.length ? "!" : activeDomains.length ? "ON" : "OFF";
    await updateToolbar(api, {
      text,
      color: missingDomains.length ? "#985b25" : activeDomains.length ? "#244d3d" : "#747972",
      title: missingDomains.length ? "Stay Focused — site access needed" : activeDomains.length ? "Stay Focused — blocking is on" : "Stay Focused — blocking is off",
    });
  }

  async function initialize() {
    if (initialized && (!expiry || expiry > now())) return;
    initialized = false;
    const stored = await api.storage.local.get(STORAGE_KEY);
    const next = readSettings(stored[STORAGE_KEY]);
    const access = await accessFor(next);
    if (nextTemporaryExpiry(next, now())) await syncExpiry(next);
    await replaceRules(access.active, next);
    if (!stored[STORAGE_KEY] || stored[STORAGE_KEY].version !== next.version) {
      await api.storage.local.set({ [STORAGE_KEY]: next });
    }
    if (!nextTemporaryExpiry(next, now())) await syncExpiry(next);
    settings = next;
    activeDomains = access.active;
    missingDomains = access.missing;
    expiry = nextTemporaryExpiry(next, now());
    initialized = true;
    await updateBadge();
  }

  function snapshot() {
    return structuredClone({ settings, activeDomains, missingDomains });
  }

  async function syncExpiry(next) {
    const when = nextTemporaryExpiry(next, now());
    if (when) {
      if (!api.alarms?.create) throw new Error("Reload Stay Focused to enable timed site access.");
      // Repeat only as a retry if rule restoration fails. Successful expiry clears it.
      await api.alarms.create(TEMPORARY_ACCESS_ALARM, { when, periodInMinutes: 1 });
    } else {
      // A stale retry alarm is harmless; never roll back a successful save for it.
      try { await api.alarms?.clear(TEMPORARY_ACCESS_ALARM); } catch { /* Retry on the next wake. */ }
    }
  }

  async function save(input) {
    await initialize();
    const next = validateSettings(input);
    const access = await accessFor(next);
    if (access.missing.length) throw new Error(`Allow site access to save: ${access.missing.join(", ")}.`);
    const previousDomains = [...activeDomains];
    if (nextTemporaryExpiry(next, now())) await syncExpiry(next);
    try {
      await replaceRules(access.active, next);
      await api.storage.local.set({ [STORAGE_KEY]: next });
    } catch (error) {
      // Restore the timer as well as rules if any part of the save fails.
      try {
        await replaceRules(previousDomains, settings);
        await syncExpiry(settings);
      } catch (rollbackError) {
        initialized = false;
        console.error("Could not restore rules", rollbackError);
      }
      throw error;
    }
    settings = next;
    activeDomains = access.active;
    missingDomains = access.missing;
    expiry = nextTemporaryExpiry(next, now());
    if (!expiry) await syncExpiry(next);
    await updateBadge();
    return snapshot();
  }

  const setAllowedToday = (category, allow) => serialize(async () => {
    await initialize();
    if (!TEMPORARY_CATEGORIES.includes(category) || typeof allow !== "boolean") {
      throw new Error("Choose whether to allow LinkedIn or YouTube today.");
    }
    // Confirm permissions needed to restore blocking before granting the exception.
    for (const domain of CATEGORY_DOMAINS[category]) {
      if (!await api.permissions.contains({ origins: [originPattern(domain)] })) {
        throw new Error(`Restore ${domain} site access in Settings before allowing it today.`);
      }
    }
    return save({ ...settings, categories: { ...settings.categories, [category]: true },
      [`${category}AllowedUntil`]: allow ? nextLocalMidnight(now()) : 0 });
  });

  const setMediaSiteToday = (value, allow) => serialize(async () => {
    await initialize();
    if (typeof allow !== "boolean") throw new Error("Choose whether to allow this news site today.");
    const { domain, url } = parseNewsLink(value, settings.mediaDomains);
    if (!settings.categories.media) throw new Error("News & media blocking is off. Turn it on in Settings to use a temporary exception.");
    // A publisher may have overlapping custom entries; verify each before pausing.
    for (const entry of settings.mediaDomains.filter((entry) => isSubdomainOf(entry, domain))) {
      if (!await api.permissions.contains({ origins: [originPattern(entry)] })) {
        throw new Error(`Restore ${entry} site access in Settings before allowing it today.`);
      }
    }
    const mediaAllowedUntil = Object.fromEntries(activeMediaAllowances(settings, now()));
    if (allow) mediaAllowedUntil[domain] = nextLocalMidnight(now());
    else delete mediaAllowedUntil[domain];
    const next = { ...settings, mediaAllowedUntil };
    if (allow && matchBlockedDomain(url, blockedDomains(next, now()))) {
      throw new Error("This site is also blocked by another category. Update that category in Settings first.");
    }
    return save(next);
  });

  return {
    getState: () => serialize(async () => { await initialize(); return snapshot(); }),
    refreshSettings: () => serialize(async () => {
      const stored = await api.storage.local.get(STORAGE_KEY);
      const next = readSettings(stored[STORAGE_KEY]);
      if (!initialized || (expiry && expiry <= now()) || JSON.stringify(next) !== JSON.stringify(settings)) {
        initialized = false;
        await initialize();
      }
      return snapshot();
    }),
    save: (input) => serialize(() => save(input)),
    setLinkedInToday: (allow) => setAllowedToday("linkedin", allow),
    setYouTubeToday: (allow) => setAllowedToday("youtube", allow),
    setMediaSiteToday,
    refreshAccess: () => serialize(async () => {
      await initialize();
      const access = await accessFor(settings);
      await replaceRules(access.active, settings);
      activeDomains = access.active;
      missingDomains = access.missing;
      await updateBadge();
      return snapshot();
    }),
  };
}
