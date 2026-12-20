import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("each browser build ships a fresh versioned checklist and verification rejects missing or changed copies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "stay-focused-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ["scripts", "extension", "docs/release-checklist.md"]) {
    await cp(new URL("../" + path, import.meta.url), join(root, path), { recursive: true });
  }
  const manifest = join(root, "extension/manifest.json");
  const data = JSON.parse(await readFile(manifest, "utf8"));
  data.version = "9.8.7";
  await writeFile(manifest, JSON.stringify(data));
  const run = (file) => execFileSync(process.execPath, ["scripts/" + file], { cwd: root, stdio: "pipe" });
  const reject = () => {
    const result = spawnSync(process.execPath, ["scripts/verify-packages.mjs"], { cwd: root, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /checklist/i);
  };
  run("package.mjs");
  run("build-safari.mjs");
  run("verify-packages.mjs");

  for (const [browser, builder] of [["Chrome", "package.mjs"], ["Safari", "build-safari.mjs"]]) {
    const file = join(root, "dist", "stay-focused-" + browser.toLowerCase() + "-9.8.7-checklist.md");
    const blank = await readFile(file, "utf8");
    assert.ok(blank.includes(browser + " 9.8.7"));
    assert.match(blank, /- \[ \]/);
    assert.doesNotMatch(blank, /- \[x\]/i);
    assert.match(blank, /^- \[ \] .*address bar.*blank tab.*fail/im);
    for (const link of ["techcrunch.com/", "timesofindia.indiatimes.com/us", "www.amazon.com/",
      "aws.amazon.com/", "www.youtube.com/watch?v=U9mJuUkhUzk", "www.youtube.com/shorts/"]) {
      assert.ok(blank.includes("https://" + link), "Missing release check for " + link);
    }
    await rm(file);
    reject();
    await writeFile(file, blank.replace("9.8.7", "9.8.6"));
    reject();
    await writeFile(file, blank.replace("- [ ]", "- [x]"));
    reject();
    run(builder);
    assert.equal(await readFile(file, "utf8"), blank);
  }
  run("verify-packages.mjs");

  const template = join(root, "docs/release-checklist.md");
  const source = await readFile(template, "utf8");
  await writeFile(template, source.replace("- [ ]", "- [x]"));
  assert.throws(() => run("package.mjs"), /blank checks only/);
});
