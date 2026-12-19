import { mkdir, rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { checkResources, resources } from "./lib/resources.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
await checkResources(join(root, "extension"));
const { version } = JSON.parse(await readFile(join(root, "extension", "manifest.json"), "utf8"));
if (!/^\d+(?:\.\d+){1,3}$/.test(version)) throw new Error("Invalid extension version.");
const output = join(root, "dist", `stay-focused-chrome-${version}.zip`);
await mkdir(join(root, "dist"), { recursive: true });
await rm(output, { force: true });
const result = spawnSync("zip", ["-qX", output, ...resources], { cwd: join(root, "extension"), encoding: "utf8" });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(result.stderr || "Could not package extension.");
console.log(output);
