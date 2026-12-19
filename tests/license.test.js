import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const oneLine = (text) => text.trim().replace(/\s+/g, " ");

test("package metadata and the offline Settings notice agree with LICENSE", async () => {
  const license = await read("LICENSE");
  assert.match(license, /^MIT License\s+Copyright \(c\) 2026 amitmodi\b/);
  assert.equal(JSON.parse(await read("package.json")).license, "MIT");
  assert.equal(JSON.parse(await read("package-lock.json")).packages[""].license, "MIT");
  const html = await read("extension/options.html");
  const notice = html.match(/<details[^>]*\bid="license"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(notice, "Include the license in the Chrome and Safari settings page");
  assert.equal(oneLine(notice[1].replace(/<\/?(?:p|summary)>/g, " ")), oneLine(license));
});
