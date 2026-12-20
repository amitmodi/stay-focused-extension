import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const template = new URL("../../docs/release-checklist.md", import.meta.url);

export async function releaseChecklist(dist, browser, version) {
  const body = await readFile(template, "utf8");
  if (!/^- \[ \] /m.test(body) || /^\s*- \[x\] /im.test(body)) {
    throw new Error("The release checklist must contain blank checks only.");
  }
  return {
    path: join(dist, `stay-focused-${browser.toLowerCase()}-${version}-checklist.md`),
    text: `**Stay Focused for ${browser} ${version}**\n\n${body}`,
  };
}

export async function writeReleaseChecklist(dist, browser, version) {
  const { path, text } = await releaseChecklist(dist, browser, version);
  await writeFile(path, text);
  console.log("Release checklist: " + path);
}
