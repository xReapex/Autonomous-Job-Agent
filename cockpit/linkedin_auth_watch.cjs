const { dirname, join, resolve } = require("node:path");
const { mkdir, readFile, rename, writeFile } = require("node:fs/promises");
const { spawnSync } = require("node:child_process");

const DEFAULT_CDP = process.env.BROWSER_CDP_URL || "http://127.0.0.1:9222";
// Same resolution as cockpit/config.ts (plain CommonJS so it also runs under Node):
// JC_ROOT = env or the repository root, JC_DATA = env or $JC_ROOT/data.
const JC_ROOT = resolve(process.env.JC_ROOT || join(__dirname, ".."));
const JC_DATA = resolve(process.env.JC_DATA || join(JC_ROOT, "data"));
const DEFAULT_STATE = process.env.LINKEDIN_AUTH_WATCH_STATE || join(JC_DATA, "linkedin_auth_watch_state.json");
const KICK = join(JC_ROOT, "hermes", "scripts", "kick_job_agent.py");
const PYTHON_BIN = process.env.PYTHON_BIN || "python3";

function hasLiveLinkedinCookie(cookies, now = Date.now()) {
  return Array.isArray(cookies) && cookies.some((cookie) => {
    if (cookie?.name !== "li_at" || !cookie.value) return false;
    const domain = String(cookie.domain || "").replace(/^\./, "");
    if (domain && !/(^|\.)linkedin\.com$/i.test(domain)) return false;
    const expires = Number(cookie.expires);
    return !Number.isFinite(expires) || expires <= 0 || expires * 1000 > now;
  });
}

async function cdpCookies(cdpUrl) {
  const root = String(cdpUrl || "").replace(/\/$/, "");
  const response = await fetch(`${root}/json/version`, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`CDP discovery HTTP ${response.status}`);
  const webSocketUrl = String((await response.json())?.webSocketDebuggerUrl || "");
  if (!/^wss?:\/\//i.test(webSocketUrl)) throw new Error("CDP browser websocket unavailable");
  const socket = new WebSocket(webSocketUrl);
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("CDP cookie request timed out"));
    }, 5_000);
    const fail = () => {
      clearTimeout(timeout);
      reject(new Error("CDP cookie request failed"));
    };
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ id: 1, method: "Storage.getCookies" }));
    }, { once: true });
    socket.addEventListener("message", (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.id !== 1) return;
      clearTimeout(timeout);
      socket.close();
      if (message.error) reject(new Error("CDP rejected cookie request"));
      else resolve(Array.isArray(message.result?.cookies) ? message.result.cookies : []);
    });
  });
}

async function detectAuthenticatedSession(cdpUrl = DEFAULT_CDP) {
  // Do not navigate or print cookie values. Reading the cookie jar is enough to
  // observe the user's explicit login without polling LinkedIn's servers.
  return hasLiveLinkedinCookie(await cdpCookies(cdpUrl));
}

async function readState(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return { ready: parsed?.ready === true };
  } catch (error) {
    return { ready: false };
  }
}

async function writeState(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

function kickApplicationWorker() {
  const result = spawnSync(PYTHON_BIN, [KICK], {
    stdio: "ignore",
    timeout: 120_000,
  });
  return result.error ? 1 : Number(result.status ?? 1);
}

async function runWatcher(options = {}) {
  const stateFile = options.stateFile || DEFAULT_STATE;
  const now = options.now || Date.now();
  const detect = options.detect || detectAuthenticatedSession;
  const kick = options.kick || kickApplicationWorker;
  const previous = await readState(stateFile);
  let ready;
  try {
    ready = await detect();
  } catch (error) {
    // A browser restart is not a logout. Keep the last known state and retry on
    // the next timer tick rather than creating a false transition.
    return {
      ready: previous.ready,
      transitioned: false,
      unavailable: true,
      diagnostic: error instanceof Error ? error.message : "CDP unavailable",
    };
  }
  if (!ready) {
    await writeState(stateFile, { ready: false, checkedAt: new Date(now).toISOString() });
    return { ready: false, transitioned: false, unavailable: false };
  }
  if (previous.ready) {
    return { ready: true, transitioned: false, unavailable: false };
  }

  const exitCode = await kick();
  if (exitCode === 0) {
    await writeState(stateFile, { ready: true, checkedAt: new Date(now).toISOString() });
  }
  return { ready: true, transitioned: exitCode === 0, unavailable: false, exitCode };
}

module.exports = {
  hasLiveLinkedinCookie,
  cdpCookies,
  detectAuthenticatedSession,
  readState,
  runWatcher,
};

if (require.main === module) {
  runWatcher()
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exit(result.exitCode || 0);
    })
    .catch(() => process.exit(1));
}
