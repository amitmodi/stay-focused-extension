import { copyFile, lstat, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

// Both browser builds use this list. Untracked notes, exports and new files
// cannot enter a package just because they are in the extension directory.
export const resources = [
  "manifest.json", "background.js", "styles.css", "feedback-ui.js",
  "youtube-focus.css", "youtube-focus.js",
  ...["blocked", "feedback", "options", "popup", "work-news"].flatMap((page) => [page + ".html", page + ".js"]),
  ...["controller", "feedback", "platform", "rules", "settings", "youtube"].map((file) => "lib/" + file + ".js"),
  "icons/mark.svg", ...[16, 32, 48, 128].map((size) => "icons/icon-" + size + ".png"),
].sort();

export async function checkResources(source) {
  for (const directory of [source, join(source, "lib"), join(source, "icons")]) {
    if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a regular resource directory.");
  }
  for (const file of resources) {
    if (!(await lstat(join(source, file))).isFile()) throw new Error("Expected a regular resource file: " + file);
  }
}

export async function copyResources(source, destination) {
  await checkResources(source);
  for (const file of resources) {
    const target = join(destination, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(source, file), target);
  }
}
