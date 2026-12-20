import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { prepareSafariResources, APP_ID, EXTENSION_ID, MACOS_MIN_VERSION } from "./lib/safari.mjs";
import { writeReleaseChecklist } from "./lib/release-checklist.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dist = join(root, "dist");
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--app")) throw new Error("Usage: node scripts/build-safari.mjs [--app]");
const buildApp = args.includes("--app");
if (buildApp && process.platform !== "darwin") throw new Error("The macOS app requires a Mac with Apple Command Line Tools or Xcode.");

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed:\n${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

await mkdir(dist, { recursive: true });
const staging = await mkdtemp(join(dist, ".safari-build-"));
try {
  const resources = join(staging, "extension");
  const manifest = await prepareSafariResources(join(root, "extension"), resources);
  const destination = join(dist, "safari", "extension");
  let app;
  if (buildApp) {
    const sdk = run("xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
    const clang = run("xcrun", ["--find", "clang"]);
    const lipo = run("xcrun", ["--find", "lipo"]);
    app = join(staging, "Stay Focused.app");
    const contents = join(app, "Contents");
    const plugin = join(contents, "PlugIns", "StayFocusedExtension.appex");
    const pluginContents = join(plugin, "Contents");
    for (const dir of [join(contents, "MacOS"), join(contents, "Resources"), join(pluginContents, "MacOS")]) await mkdir(dir, { recursive: true });
    await cp(resources, join(pluginContents, "Resources"), { recursive: true });

    async function plist(path, value) {
      await writeFile(path, JSON.stringify(value));
      run("plutil", ["-convert", "xml1", path]);
    }
    const common = {
      // This wrapper has no localized bundles. Use the system's default English localization.
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleShortVersionString: manifest.version, CFBundleVersion: manifest.version,
      LSMinimumSystemVersion: MACOS_MIN_VERSION,
    };
    // A supplied identity must already exist locally; this script never enrolls,
    // downloads certificates, notarizes, or publishes anything.
    const identity = process.env.SAFARI_SIGNING_IDENTITY || "-";
    await plist(join(contents, "Info.plist"), {
      ...common, CFBundleIdentifier: APP_ID, CFBundleName: "Stay Focused",
      CFBundleDisplayName: "Stay Focused", CFBundleExecutable: "StayFocused",
      CFBundlePackageType: "APPL", NSPrincipalClass: "NSApplication",
      NSHighResolutionCapable: true, CFBundleIconFile: "AppIcon.icns",
      StayFocusedExtensionIdentifier: EXTENSION_ID, StayFocusedLocalBuild: identity === "-",
    });
    await plist(join(pluginContents, "Info.plist"), {
      ...common, CFBundleIdentifier: EXTENSION_ID, CFBundleName: "Stay Focused",
      CFBundleDisplayName: "Stay Focused", CFBundleExecutable: "StayFocusedExtension",
      CFBundlePackageType: "XPC!", NSHumanReadableDescription: manifest.description,
      NSExtension: {
        NSExtensionPointIdentifier: "com.apple.Safari.web-extension",
        NSExtensionPrincipalClass: "StayFocusedWebExtensionHandler",
      },
    });
    const compile = ["-fobjc-arc", "-O2", "-Wall", "-Wextra", "-Werror", "-Wno-unused-parameter", "-isysroot", sdk,
      `-mmacosx-version-min=${MACOS_MIN_VERSION}`, "-arch", "arm64", "-arch", "x86_64"];
    run(clang, [...compile, "-framework", "AppKit", "-framework", "SafariServices", join(root, "safari", "App.m"), "-o", join(contents, "MacOS", "StayFocused")]);
    run(clang, [...compile, "-fapplication-extension", "-framework", "Foundation", "-Wl,-e,_NSExtensionMain",
      join(root, "safari", "ExtensionHandler.m"), "-o", join(pluginContents, "MacOS", "StayFocusedExtension")]);
    for (const binary of [join(contents, "MacOS", "StayFocused"), join(pluginContents, "MacOS", "StayFocusedExtension")]) {
      const architectures = new Set(run(lipo, ["-archs", binary]).split(/\s+/));
      if (!architectures.has("arm64") || !architectures.has("x86_64")) throw new Error("Safari build is missing a required Mac architecture.");
    }
    await cp(join(root, "safari", "AppIcon.icns"), join(contents, "Resources", "AppIcon.icns"));
    const sign = ["--force", "--sign", identity, "--entitlements", join(root, "safari", "Sandbox.entitlements")];
    if (identity !== "-") sign.push("--options", "runtime");
    run("codesign", [...sign, plugin]);
    run("codesign", [...sign, app]);
    run("codesign", ["--verify", "--deep", "--strict", app]);
  }

  await mkdir(join(dist, "safari"), { recursive: true });
  await rm(destination, { recursive: true, force: true });
  await rename(resources, destination);
  const resourceZip = join(dist, `stay-focused-safari-resources-${manifest.version}.zip`);
  await rm(resourceZip, { force: true });
  const zipped = spawnSync("zip", ["-qr", resourceZip, "."], { cwd: destination, encoding: "utf8" });
  if (zipped.error || zipped.status !== 0) throw zipped.error || new Error(zipped.stderr);
  console.log(`Safari resources: ${destination}\nSafari resource ZIP: ${resourceZip}`);
  if (app) {
    const appDestination = join(dist, "safari", "Stay Focused.app");
    await rm(appDestination, { recursive: true, force: true });
    await rename(app, appDestination);
    const appZip = join(dist, `stay-focused-safari-macos-${manifest.version}.zip`);
    await rm(appZip, { force: true });
    run("ditto", ["-c", "-k", "--norsrc", "--noextattr", "--noacl", "--keepParent", appDestination, appZip]);
    console.log(`Safari app: ${appDestination}\nSafari app ZIP: ${appZip}\nSignature and universal binaries verified. Enable the extension in Safari to test actual blocking.`);
  }
  await writeReleaseChecklist(dist, "Safari", manifest.version);
} finally {
  await rm(staging, { recursive: true, force: true });
}
