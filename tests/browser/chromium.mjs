import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const executablePath = process.env.CHROMIUM_EXECUTABLE ||
  (process.platform === "darwin" && existsSync(macChrome) ? macChrome : chromium.executablePath());

// The browser's redirect rule and the open-tab guard can both navigate a tab.
// Check the resulting extension page, even if one navigation superseded the other.
export async function waitForReminder(page, base, site = null) {
  await page.waitForFunction(({ prefix, site }) => {
    const actual = new URL(location.href).searchParams.get("site");
    return location.href.startsWith(prefix) && actual && (!site || actual === site) &&
      document.readyState === "complete" && document.querySelector(".reminder-title")?.textContent.trim();
  }, { prefix: base + "blocked.html?", site }, { timeout: 15000 });
  await page.locator(".reminder-title").waitFor({ state: "visible" });
}
