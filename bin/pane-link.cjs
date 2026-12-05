// The SSH link from a laptop to Pane on a computer that stays on. One copy,
// used by `pane-server connect` and by the Mac app's "Connect to a Server…".
// It forwards one local port and nothing else, and comes back by itself after
// the laptop wakes.
const { spawn } = require("node:child_process");

const DEFAULT_PORT = 7968; // Not 6968, so a Pane on the laptop keeps its own port.

/** Empty when the port is usable, otherwise the sentence to show. */
function portProblem(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? "" : `"${value}" is not a usable port. Pick a number from 1024 to 65535.`;
}

/** Empty when the host is safe to hand to ssh, otherwise the sentence to show.
 * The host goes to ssh as one argument, never through a shell, and can never
 * be read as an ssh option. */
function hostProblem(host) {
  return typeof host === "string" && host && !host.startsWith("-") && /^[A-Za-z0-9._@:\[\]-]+$/.test(host)
    ? "" : `"${host}" does not look like an ssh host. Use something like me@my-server.`;
}

// The server only answers to its own port number, so both ends use the same one.
function sshArgs(host, port) {
  return ["-N", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
    "-L", `127.0.0.1:${port}:127.0.0.1:${port}`, "--", host];
}

async function reachable(port) {
  try {
    const response = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2500) });
    return response.ok && /text\/html/.test(response.headers.get("content-type") || "");
  } catch { return false; }
}

/**
 * Keep one SSH forward to Pane on `host` alive until stop() is called.
 *   on({ state: "connecting" })              once, before the first try
 *   on({ state: "connected", address })      each time Pane answers through ssh
 *   on({ state: "lost", retryMs })           each time the link drops after that
 * `closed` settles with a sentence when the link could never be made, and with
 * nothing after stop(). `quiet` keeps ssh off the terminal and puts its last
 * words in that sentence instead (an app has no terminal to show them in).
 */
function openLink({ host, port, ssh, quiet = false, on = () => {} }) {
  let stopping = false, child = null, wake = () => {};
  const pause = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); wake = () => { clearTimeout(timer); resolve(); }; });
  const run = async () => {
    const problem = hostProblem(host) || portProblem(port);
    if (problem) return problem;
    if (await reachable(port)) return `Something on this laptop already answers on port ${port}. Close it, or use another port on both sides.`;
    let everUp = false, wait = 2000;
    on({ state: "connecting" });
    while (!stopping) {
      let exited = false, said = "";
      const current = child = spawn(ssh || process.env.PANE_SSH || "ssh", sshArgs(host, port), { stdio: quiet ? ["ignore", "ignore", "pipe"] : "inherit" });
      const done = new Promise(resolve => {
        current.once("exit", () => { exited = true; resolve(); });
        // A missing ssh never "exits"; it only reports an error.
        current.once("error", error => { said = error.code === "ENOENT" ? "ssh was not found on this laptop." : error.message; exited = true; resolve(); });
      });
      current.stderr?.on("data", data => { said = (said + data).slice(-600); });
      // SSH is up once Pane answers through it.
      let up = false;
      for (let tries = 0; tries < 40 && !exited && !up && !stopping; tries++) { up = await reachable(port); if (!up) await pause(500); }
      if (stopping) break;
      if (up) {
        everUp = true; wait = 2000;
        on({ state: "connected", address: `http://localhost:${port}` });
      } else if (!exited) {
        current.kill();
        if (!everUp) return `Reached ${host}, but Pane is not answering there. On that computer, run:\n\n  pane-server serve${port === DEFAULT_PORT ? "" : ` --port ${port}`}\n`;
      }
      await done;
      if (stopping) break;
      if (!everUp) {
        const last = said.trim().split("\n").pop();
        return last === "ssh was not found on this laptop." ? last
          : `Could not connect to ${host}. Check that "ssh ${host}" works, then try again.${last ? `\n\nssh said: ${last}` : ""}`;
      }
      // A closed laptop drops the link. The agents never noticed; just reconnect.
      on({ state: "lost", retryMs: wait });
      await pause(wait); wait = Math.min(wait * 2, 30_000);
    }
  };
  return { closed: run(), stop() { stopping = true; child?.kill(); wake(); } };
}

module.exports = { DEFAULT_PORT, portProblem, hostProblem, sshArgs, reachable, openLink };
