import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resources } from "./lib/resources.mjs";
import { safariManifest } from "./lib/safari.mjs";
import { releaseChecklist } from "./lib/release-checklist.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "extension/manifest.json"), "utf8"));
const dist = join(root, "dist");
const chrome = new Map();
for (const name of resources) chrome.set(name, await readFile(join(root, "extension", name)));
const safari = new Map(chrome);
safari.set("manifest.json", Buffer.from(JSON.stringify(safariManifest(manifest), null, 2) + "\n"));

function verify(kind, expected) {
  const zip = join(dist, "stay-focused-" + kind + "-" + manifest.version + ".zip");
  const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trimEnd().split("\n");
  const files = names.filter((name) => !name.endsWith("/")).sort();
  const allowed = [...expected.keys()].sort();
  assert.ok(names.every((name) => allowed.some((file) => file === name || (name.endsWith("/") && file.startsWith(name)))),
    "Unexpected archive entry in " + kind);
  assert.deepEqual(files, allowed, "Missing or duplicate package entry");
  for (const [name, bytes] of expected) {
    const actual = execFileSync("unzip", ["-p", zip, name], { maxBuffer: 10 * 1024 * 1024 });
    assert.ok(actual.equals(bytes), "Archive differs from reviewed build input: " + name);
  }
  console.log("Verified " + files.length + " files in " + kind + " " + manifest.version);
}

for (const browser of ["Chrome", "Safari"]) {
  const { path, text } = await releaseChecklist(dist, browser, manifest.version);
  assert.ok(await readFile(path, "utf8") === text, "Incorrect or edited release checklist for " + browser);
  console.log("Verified blank release checklist for " + browser + " " + manifest.version);
}

verify("chrome", chrome);
verify("safari-resources", safari);
if (process.argv.includes("--app")) {
  const app = "Stay Focused.app/Contents/";
  const plugin = app + "PlugIns/StayFocusedExtension.appex/Contents/";
  const files = new Map();
  for (const [name, bytes] of safari) files.set(plugin + "Resources/" + name, bytes);
  for (const [base, binary] of [[app, "StayFocused"], [plugin, "StayFocusedExtension"]]) {
    for (const part of ["Info.plist", "_CodeSignature/CodeResources", "MacOS/" + binary]) {
      files.set(base + part, await readFile(join(dist, "safari", base, part)));
    }
  }
  files.set(app + "Resources/AppIcon.icns", await readFile(join(root, "safari/AppIcon.icns")));
  verify("safari-macos", files);
}
