import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

if (process.platform !== "darwin") throw new Error("WebKit extension testing requires macOS 15.4 or later.");
const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const bundle = join(root, "dist", "safari", "Stay Focused.app", "Contents", "PlugIns", "StayFocusedExtension.appex");
await access(bundle); // Run npm run package:safari first.
const temp = await mkdtemp(join(tmpdir(), "stay-focused-webkit-"));
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error || result.status !== 0) throw result.error || new Error(result.stderr || `${command} exited ${result.status}`);
  return result.stdout?.trim();
}
try {
  const clang = run("xcrun", ["--find", "clang"]);
  const sdk = run("xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
  const executable = join(temp, "WebKitSmoke");
  run(clang, ["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-Wno-unused-parameter", "-isysroot", sdk,
    "-mmacosx-version-min=15.4", "-framework", "AppKit", "-framework", "WebKit", join(root, "tests", "WebKitSmoke.m"), "-o", executable]);
  run(executable, [bundle], { stdio: "inherit", timeout: 180000 });
} finally { await rm(temp, { recursive: true, force: true }); }
