import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { copyResources } from "./resources.mjs";

export const SAFARI_MIN_VERSION = "17.2";
export const MACOS_MIN_VERSION = "14.2";
export const APP_ID = "local.stayfocused.safari";
export const EXTENSION_ID = `${APP_ID}.Extension`;

export function safariManifest(chromeManifest) {
  const manifest = structuredClone(chromeManifest);
  delete manifest.minimum_chrome_version;
  // Safari manages private browsing and profile access in its own settings.
  delete manifest.incognito;
  manifest.browser_specific_settings = { safari: { strict_min_version: SAFARI_MIN_VERSION } };
  return manifest;
}

export async function prepareSafariResources(source, destination) {
  await copyResources(source, destination);
  const manifest = safariManifest(JSON.parse(await readFile(join(source, "manifest.json"), "utf8")));
  if (!/^\d+(?:\.\d+){1,3}$/.test(manifest.version)) throw new Error("Invalid extension version.");
  await writeFile(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
