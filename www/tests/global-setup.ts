import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WWW = path.resolve(__dirname, "..");
const DOCS = path.resolve(WWW, "../docs");
const COMPILER_DIR = path.resolve(
  WWW,
  "../../esp32-compiler/arduino-esp32-v2.0.12",
);
const COMPILER_URL = "http://localhost:8091/healthz";

// Before the tests: the build they test must be current, and the local
// compile service the page calls from localhost must be up
export default async function globalSetup() {
  checkBuild();
  await ensureCompileService();
}

// The tests run the build in ../docs, not the sources: refuse a stale one
function checkBuild() {
  const bundle = path.join(DOCS, "bundle.js");
  if (!fs.existsSync(bundle)) {
    throw new Error("No build in ../docs. Run `npm run build` first.");
  }
  const built = fs.statSync(bundle).mtimeMs;
  const sources = [path.join(WWW, "src"), path.join(WWW, "static")];
  const newer = sources.flatMap((dir) =>
    (fs.readdirSync(dir, { recursive: true }) as string[])
      .map((name) => path.join(dir, name))
      .filter((file) => fs.statSync(file).isFile())
      .filter((file) => fs.statSync(file).mtimeMs > built),
  );
  if (newer.length > 0) {
    throw new Error(
      `../docs is older than ${path.relative(WWW, newer[0])}` +
        `${newer.length > 1 ? ` and ${newer.length - 1} more` : ""}. ` +
        "Run `npm run build` first.",
    );
  }
}

async function isUp(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

async function waitFor(what: string, seconds: number, ready: () => Promise<boolean>) {
  for (let i = 0; i < seconds; i++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out after ${seconds} s waiting for ${what}`);
}

// Start the compile service in Docker if it is not answering, starting
// Docker Desktop first if need be. It is left running for the next run.
async function ensureCompileService() {
  if (await isUp(COMPILER_URL)) return;

  const dockerUp = () =>
    spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
  if (!dockerUp()) {
    console.log("Starting Docker Desktop...");
    execFileSync("open", ["-a", "Docker"]);
    await waitFor("Docker Desktop", 120, async () => dockerUp());
  }

  console.log("Starting the compile service on :8091...");
  execFileSync("./local_run.sh", ["-d", "--name", "bittle-compile-api"], {
    cwd: COMPILER_DIR,
    stdio: "inherit",
  });
  await waitFor("the compile service", 60, () => isUp(COMPILER_URL));
}
