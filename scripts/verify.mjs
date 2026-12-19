import { readFile, access, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { defaults, blockedDomains, originPattern } from "../extension/lib/settings.js";
import { checkResources, resources } from "./lib/resources.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const extension = join(root, "extension");
const manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
assert.equal(manifest.version, JSON.parse(await readFile(join(root, "package.json"), "utf8")).version);
await checkResources(extension);
const sources = (await readdir(extension, { recursive: true, withFileTypes: true }))
  .filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store")
  .map((entry) => join(entry.parentPath ?? entry.path, entry.name).slice(extension.length + 1)).sort();
assert.deepEqual(sources, resources, "Review changes to packaged resources");
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.background.type, "module");
assert.deepEqual(manifest.permissions.sort(), ["alarms", "declarativeNetRequestWithHostAccess", "storage"]);
assert.deepEqual([...manifest.host_permissions].sort(), blockedDomains(defaults()).map(originPattern).sort());
assert.equal(manifest.host_permissions.includes("<all_urls>"), false);
for (const path of [manifest.background.service_worker, manifest.action.default_popup, manifest.options_page, ...Object.values(manifest.icons), ...manifest.web_accessible_resources.flatMap((entry) => entry.resources), ...manifest.content_scripts.flatMap((entry) => [...entry.js, ...entry.css])]) {
  await access(join(extension, path));
}
assert.deepEqual(manifest.content_scripts[0].matches, ["*://*.youtube.com/*", "*://*.youtu.be/*"]);
assert.equal(manifest.content_scripts[0].run_at, "document_start");
assert.equal(manifest.content_scripts[0].all_frames, false);
async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { await inspect(path); continue; }
    if (/\.(js|mjs)$/.test(path)) {
      const result = spawnSync(process.execPath, ["--check", path], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
    }
    if (path.endsWith(".html")) {
      const html = await readFile(path, "utf8");
      assert.ok(!/\son[a-z]+\s*=/i.test(html), `Inline event handler in ${path}`);
      assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(html), `Inline script in ${path}`);
      for (const [, target] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
        assert.ok(!/^https?:/.test(target), `Remote asset in ${path}`);
        await access(join(extension, target));
      }
    }
  }
}
await inspect(extension);
console.log("Verified manifest, host coverage, packaged resources, CSP-safe HTML, and JavaScript syntax.");
