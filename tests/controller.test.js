import test from "node:test";
import assert from "node:assert/strict";
import { createController } from "../extension/lib/controller.js";
import { defaults, blockedDomains } from "../extension/lib/settings.js";
import { originalMediaList } from "./fixtures/original-media-list.js";
import { buildRules } from "../extension/lib/rules.js";

function fixture(saved, options) {
  const data = { settings: saved && structuredClone(saved), rules: [], denied: new Set(), failRules: false, failStorage: false, failAlarm: false, alarms: new Map(), writes: 0 };
  const api = {
    alarms: {
      create: async (name, info) => {
        if (data.failAlarm) throw new Error("Alarm unavailable");
        data.alarms.set(name, structuredClone(info));
      },
      clear: async (name) => data.alarms.delete(name),
    },
    runtime: { getURL: (path) => `chrome-extension://test/${path}` },
    storage: { local: {
      get: async () => ({ settings: structuredClone(data.settings) }),
      set: async (values) => {
        if (data.failStorage) { data.failStorage = false; throw new Error("Storage unavailable"); }
        data.settings = structuredClone(values.settings); data.writes++;
      },
    } },
    permissions: { contains: async ({ origins }) => !data.denied.has(origins[0]) },
    declarativeNetRequest: {
      getDynamicRules: async () => structuredClone(data.rules),
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        if (data.failRules) { data.failRules = false; throw new Error("Rules unavailable"); }
        data.rules = [...data.rules.filter(({ id }) => !removeRuleIds.includes(id)), ...structuredClone(addRules)];
      },
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  return { data, api, controller: createController(api, options) };
}

test("fresh initialization installs rules and persists defaults once", async () => {
  const { data, controller } = fixture();
  const state = await controller.getState();
  assert.equal(state.activeDomains.length, blockedDomains(defaults()).length);
  assert.equal(data.rules.length, buildRules(blockedDomains(defaults()), (path) => `chrome-extension://test/${path}`, defaults()).length);
  assert.equal(data.writes, 1);
  await controller.getState();
  assert.equal(data.writes, 1);
});

test("a work article grants only its news publisher until midnight and never saves the article URL", async () => {
  let now = new Date(2026, 11, 1, 10).getTime();
  const { data, controller } = fixture(defaults(), { now: () => now });
  const before = await controller.getState();
  const article = "https://siliconangle.com/engineering/example-demo-article/?utm_source=work#voice";
  const allowed = await controller.setMediaSiteToday(article, true);
  const midnight = new Date(2026, 11, 2).getTime();
  assert.deepEqual(allowed.settings, { ...before.settings, mediaAllowedUntil: { "siliconangle.com": midnight } });
  assert.deepEqual(allowed.activeDomains, before.activeDomains.filter((domain) => domain !== "siliconangle.com"));
  assert.ok(!JSON.stringify(data.settings).includes("awsreinvent"));
  assert.deepEqual([...data.alarms.values()], [{ when: midnight, periodInMinutes: 1 }]);
  assert.ok(allowed.activeDomains.includes("techcrunch.com"));
  assert.ok(allowed.activeDomains.includes("venturebeat.com"));
  now = midnight;
  assert.deepEqual((await controller.getState()).activeDomains, before.activeDomains);
  assert.equal(data.alarms.size, 0);
});

test("separate publishers and LinkedIn/YouTube passes survive restarts and can be ended independently", async () => {
  const options = { now: () => new Date(2026, 11, 1, 10).getTime() };
  const { api, data, controller } = fixture(defaults(), options);
  await controller.setLinkedInToday(true);
  await controller.setYouTubeToday(true);
  await controller.setMediaSiteToday("siliconangle.com", true);
  await controller.setMediaSiteToday("techcrunch.com", true);
  const all = await controller.setMediaSiteToday("venturebeat.com", true);
  data.alarms.clear();
  const restarted = createController(api, options);
  assert.deepEqual(await restarted.getState(), all);
  assert.equal(data.alarms.size, 1);
  const after = await restarted.setMediaSiteToday("techcrunch.com", false);
  assert.ok(after.activeDomains.includes("techcrunch.com"));
  for (const domain of ["siliconangle.com", "venturebeat.com", "linkedin.com", "youtube.com", "youtu.be"]) {
    assert.equal(after.activeDomains.includes(domain), false, domain);
  }
  assert.ok(after.activeDomains.includes("cnn.com"));
});

test("a publisher exception handles overlapping media entries without bypassing other categories", async () => {
  const stored = { ...defaults(), mediaDomains: [...defaults().mediaDomains, "enterprise.venturebeat.com"] };
  const { controller } = fixture(stored);
  const allowed = await controller.setMediaSiteToday("https://enterprise.venturebeat.com/story", true);
  assert.equal(allowed.activeDomains.includes("venturebeat.com"), false);
  assert.equal(allowed.activeDomains.includes("enterprise.venturebeat.com"), false);
  assert.deepEqual(Object.keys(allowed.settings.mediaAllowedUntil), ["venturebeat.com"]);
  const conflict = fixture({ ...stored, shoppingDomains: [...stored.shoppingDomains, "venturebeat.com"] });
  await conflict.controller.getState();
  await assert.rejects(conflict.controller.setMediaSiteToday("venturebeat.com", true), /another category/);
  assert.deepEqual(conflict.data.settings.mediaAllowedUntil, {});
});

test("invalid links, missing permissions, failed timers and failed writes cannot silently allow news", async () => {
  for (const failure of ["failRules", "failStorage", "failAlarm", "permission", "unlisted"]) {
    const { controller, data } = fixture(defaults());
    const before = await controller.getState();
    const rules = structuredClone(data.rules);
    if (failure === "permission") data.denied.add("*://*.siliconangle.com/*");
    else if (failure !== "unlisted") data[failure] = true;
    await assert.rejects(controller.setMediaSiteToday(failure === "unlisted" ? "linkedin.com" : "siliconangle.com", true));
    assert.deepEqual(data.settings, before.settings);
    assert.deepEqual(data.rules, rules);
    assert.equal(data.alarms.size, 0);
  }
});

test("expired news access is blocked after sleep and retains its retry alarm after a rule failure", async () => {
  let now = new Date(2026, 11, 1, 10).getTime();
  const options = { now: () => now };
  const { controller, api, data } = fixture(defaults(), options);
  const allowed = await controller.setMediaSiteToday("siliconangle.com", true);
  now = allowed.settings.mediaAllowedUntil["siliconangle.com"] + 60_000;
  data.failRules = true;
  await assert.rejects(controller.getState());
  assert.equal(data.alarms.size, 1);
  assert.ok((await createController(api, options).getState()).activeDomains.includes("siliconangle.com"));
  assert.equal(data.alarms.size, 0);
});

test("LinkedIn today leaves all other settings and rules intact and expires at local midnight", async () => {
  let now = new Date(2026, 10, 17, 11, 0).getTime();
  const midnight = new Date(2026, 10, 18, 0, 0).getTime();
  const { data, controller } = fixture({ ...defaults(), focus: "Hiring", mediaDomains: ["cnn.com", "techcrunch.com"] }, { now: () => now });
  const before = await controller.getState();
  const allowed = await controller.setLinkedInToday(true);
  assert.deepEqual(allowed.settings, { ...before.settings, linkedinAllowedUntil: midnight });
  assert.deepEqual(allowed.activeDomains, before.activeDomains.filter((domain) => domain !== "linkedin.com"));
  assert.equal(data.rules.some((rule) => rule.condition.requestDomains.includes("linkedin.com")), false);
  assert.deepEqual([...data.alarms.values()], [{ when: midnight, periodInMinutes: 1 }]);
  now = midnight - 1;
  assert.equal((await controller.getState()).activeDomains.includes("linkedin.com"), false);
  now = midnight;
  assert.deepEqual((await controller.getState()).activeDomains, before.activeDomains);
  assert.equal(data.rules.some((rule) => rule.condition.requestDomains.includes("linkedin.com")), true);
  assert.equal(data.alarms.size, 0);
});

test("lost expiry alarms are restored on worker restart, and overdue access is blocked on wake", async () => {
  let now = new Date(2026, 10, 17, 11, 0).getTime();
  const options = { now: () => now };
  const { data, api, controller } = fixture(defaults(), options);
  const allowed = await controller.setLinkedInToday(true);
  data.alarms.clear();
  assert.deepEqual(await createController(api, options).getState(), allowed);
  assert.equal(data.alarms.size, 1);
  now = allowed.settings.linkedinAllowedUntil + 60_000;
  assert.equal((await createController(api, options).getState()).activeDomains.includes("linkedin.com"), true);
  assert.equal(data.alarms.size, 0);
});

test("timed LinkedIn access can be ended early without changing other preferences", async () => {
  const { data, controller } = fixture(defaults());
  const before = await controller.getState();
  await controller.setLinkedInToday(true);
  assert.deepEqual(await controller.setLinkedInToday(false), before);
  assert.equal(data.alarms.size, 0);
});

test("failed timer or persistence never leaves LinkedIn temporarily unblocked", async () => {
  for (const failure of ["failAlarm", "failStorage", "failRules"]) {
    const { data, controller } = fixture(defaults());
    const before = await controller.getState();
    const rules = structuredClone(data.rules);
    data[failure] = true;
    await assert.rejects(controller.setLinkedInToday(true));
    assert.deepEqual((await controller.getState()).settings, before.settings);
    assert.deepEqual(data.settings, before.settings);
    assert.deepEqual(data.rules, rules);
    assert.equal(data.alarms.size, 0);
  }
});

test("a failed expiry keeps its retry alarm until protection is restored", async () => {
  let now = new Date(2026, 10, 17, 11, 0).getTime();
  const { data, controller } = fixture(defaults(), { now: () => now });
  const allowed = await controller.setLinkedInToday(true);
  now = allowed.settings.linkedinAllowedUntil;
  data.failRules = true;
  await assert.rejects(controller.getState(), /Rules unavailable/);
  assert.equal(data.alarms.size, 1);
  assert.equal((await controller.getState()).activeDomains.includes("linkedin.com"), true);
  assert.equal(data.alarms.size, 0);
});

test("timed access requires the site permission needed to restore blocking", async () => {
  const { data, controller } = fixture(defaults());
  await controller.getState();
  data.denied.add("*://*.linkedin.com/*");
  await assert.rejects(controller.setLinkedInToday(true), /Restore linkedin.com site access/);
  assert.equal(data.settings.linkedinAllowedUntil, 0);
  assert.equal(data.alarms.size, 0);
});

test("YouTube today covers both hostnames and restores the saved video mode at midnight", async () => {
  for (const youtubeMode of ["work", "block"]) {
    let now = new Date(2026, 10, 24, 11).getTime();
    const { data, controller } = fixture({ ...defaults(), youtubeMode, focus: "Prepare a technical demo" }, { now: () => now });
    const before = await controller.getState();
    const allowed = await controller.setYouTubeToday(true);
    assert.deepEqual(allowed.settings, { ...before.settings, youtubeAllowedUntil: new Date(2026, 10, 25).getTime() });
    assert.deepEqual(allowed.activeDomains, before.activeDomains.filter((domain) => !["youtube.com", "youtu.be"].includes(domain)));
    assert.equal(data.rules.some((rule) => rule.condition.requestDomains.some((domain) => ["youtube.com", "youtu.be"].includes(domain))), false);
    now = allowed.settings.youtubeAllowedUntil;
    assert.deepEqual((await controller.getState()).activeDomains, before.activeDomains);
    assert.equal(data.settings.youtubeMode, youtubeMode);
    assert.equal(data.alarms.size, 0);
    assert.deepEqual(data.rules, buildRules(before.activeDomains, (path) => `chrome-extension://test/${path}`, before.settings));
  }
});

test("LinkedIn and YouTube exceptions are independent and survive a worker restart", async () => {
  let now = new Date(2026, 10, 24, 11).getTime();
  const options = { now: () => now };
  const { data, api, controller } = fixture(defaults(), options);
  const before = await controller.getState();
  const linkedin = await controller.setLinkedInToday(true);
  const both = await controller.setYouTubeToday(true);
  assert.equal(both.settings.linkedinAllowedUntil, linkedin.settings.linkedinAllowedUntil);
  data.alarms.clear();
  const restarted = createController(api, options);
  assert.deepEqual(await restarted.getState(), both);
  assert.equal(data.alarms.size, 1);
  const justYouTube = await restarted.setLinkedInToday(false);
  assert.ok(justYouTube.activeDomains.includes("linkedin.com"));
  assert.equal(justYouTube.activeDomains.includes("youtube.com"), false);
  assert.equal(data.alarms.size, 1);
  now = both.settings.youtubeAllowedUntil;
  assert.deepEqual((await restarted.refreshSettings()).activeDomains, before.activeDomains);
  assert.equal(data.alarms.size, 0);
});

test("YouTube timer failures and missing short-link permissions preserve blocking", async () => {
  for (const failure of ["failAlarm", "failStorage", "failRules", "permission"]) {
    const { data, controller } = fixture(defaults());
    const before = await controller.getState();
    const rules = structuredClone(data.rules);
    if (failure === "permission") data.denied.add("*://*.youtu.be/*");
    else data[failure] = true;
    await assert.rejects(controller.setYouTubeToday(true));
    assert.deepEqual(data.settings, before.settings);
    assert.deepEqual(data.rules, rules);
    assert.equal(data.alarms.size, 0);
  }
});

test("ending YouTube's exception early keeps a LinkedIn exception and all video preferences", async () => {
  const { controller, data } = fixture({ ...defaults(), youtubeScope: "developer", youtubeApprovedVideos: ["U9mJuUkhUzk"] });
  const before = await controller.setLinkedInToday(true);
  await controller.setYouTubeToday(true);
  assert.deepEqual(await controller.setYouTubeToday(false), before);
  assert.equal(data.alarms.size, 1);
});

test("the 20-site repair is persisted and installs expanded rules across worker restarts", async () => {
  const saved = { ...defaults(), version: 5, mediaDomains: [...originalMediaList], focus: "Finish the proposal" };
  const { data, api, controller } = fixture(saved);
  const state = await controller.getState();
  assert.equal(state.settings.mediaDomains.length, 143);
  assert.equal(data.settings.mediaDomains.length, 143);
  assert.equal(data.settings.focus, saved.focus);
  assert.ok(data.rules.some((rule) => rule.condition.requestDomains.includes("techcrunch.com")));
  assert.equal(data.writes, 1);
  assert.deepEqual(await createController(api).getState(), state);
  assert.equal(data.writes, 1);
});

test("worker restarts preserve user choices and replace stale rules", async () => {
  const saved = defaults(); saved.categories.youtube = false; saved.focus = "Review the design";
  const { data, controller } = fixture(saved);
  data.rules = [{ id: 999 }];
  const state = await controller.getState();
  assert.equal(state.settings.focus, saved.focus);
  assert.equal(state.activeDomains.includes("youtube.com"), false);
  assert.equal(data.rules.some(({ id }) => id === 999), false);
  assert.equal(data.writes, 0);
});

test("failed rule changes do not report a save or alter persisted settings", async () => {
  const { data, controller } = fixture();
  const previous = await controller.getState();
  data.failRules = true;
  await assert.rejects(controller.save({ ...previous.settings, focus: "New task" }), /Rules unavailable/);
  assert.deepEqual(data.settings, previous.settings);
  assert.deepEqual((await controller.getState()).settings, previous.settings);
});

test("failed persistence rolls rules back to the previous protection", async () => {
  const { data, controller } = fixture();
  const previous = await controller.getState();
  const rules = structuredClone(data.rules);
  data.failStorage = true;
  const changed = { ...previous.settings, categories: { linkedin: false, youtube: false, media: false, shopping: false, reviews: false } };
  await assert.rejects(controller.save(changed), /Storage unavailable/);
  assert.deepEqual(data.rules, rules);
  assert.deepEqual(data.settings, previous.settings);
});

test("simultaneous saves are serialized and leave rules consistent with the last settings", async () => {
  const { data, controller } = fixture();
  await controller.getState();
  const first = { ...defaults(), focus: "First" };
  const last = { ...defaults(), focus: "Last", categories: { linkedin: true, youtube: false, media: false, shopping: false, reviews: false } };
  await Promise.all([controller.save(first), controller.save(last)]);
  assert.equal(data.settings.focus, "Last");
  assert.deepEqual((await controller.getState()).activeDomains, ["linkedin.com"]);
  assert.equal(data.rules.length, 1);
});

test("missing host access is visible and prevents a misleading successful save", async () => {
  const { data, controller } = fixture();
  data.denied.add("*://*.youtube.com/*");
  const state = await controller.getState();
  assert.deepEqual(state.missingDomains, ["youtube.com"]);
  assert.equal(state.activeDomains.includes("youtube.com"), false);
  await assert.rejects(controller.save(defaults()), /Allow site access/);
  data.denied.clear();
  assert.deepEqual((await controller.refreshAccess()).missingDomains, []);
});

test("revoking access drops the affected rule but retains the user's intention to block", async () => {
  const { data, controller } = fixture();
  await controller.getState();
  data.denied.add("*://*.cnn.com/*");
  const state = await controller.refreshAccess();
  assert.equal(state.activeDomains.includes("cnn.com"), false);
  assert.equal(state.settings.categories.media, true);
  assert.equal(state.settings.mediaDomains.includes("cnn.com"), true);
});

test("initialization can recover after a transient browser failure", async () => {
  const { data, controller } = fixture();
  data.failRules = true;
  await assert.rejects(controller.getState());
  assert.deepEqual((await controller.getState()).activeDomains, blockedDomains(defaults()));
});

test("settings saved by another browser context refresh both the state and rules", async () => {
  const { data, controller } = fixture();
  await controller.getState();
  data.settings = { ...defaults(), focus: "Updated from another context", categories: { linkedin: true, youtube: false, media: false, shopping: false, reviews: false } };
  const state = await controller.refreshSettings();
  assert.equal(state.settings.focus, "Updated from another context");
  assert.deepEqual(state.activeDomains, ["linkedin.com"]);
  assert.equal(data.rules.length, 1);
});

test("upgrading replaces the old default reminder once and preserves custom reminders and settings", async () => {
  const oldDefault = "Take a breath. Close this distraction and get back to your work.";
  for (const reminder of [oldDefault, "Finish the report before opening the news."]) {
    const saved = { ...defaults(), version: 1, focus: "Review the design", reminder };
    saved.categories.youtube = false;
    const { api, data, controller } = fixture(saved);
    const expected = { ...saved, version: defaults().version, reminder: reminder === oldDefault ? defaults().reminder : reminder };
    assert.deepEqual((await controller.getState()).settings, expected);
    assert.deepEqual(data.settings, expected);
    assert.equal(data.writes, 1);
    assert.deepEqual((await createController(api).getState()).settings, expected);
    assert.equal(data.writes, 1);
  }
  const { controller } = fixture({ ...defaults(), reminder: oldDefault });
  assert.equal((await controller.getState()).settings.reminder, oldDefault);
});
