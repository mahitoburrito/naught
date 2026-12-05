#!/usr/bin/env node
// Pane on a computer that stays on. Agents run there, so closing the laptop
// does not stop them. Pane only ever listens on its own machine; the laptop
// reaches it through SSH, so nothing new is open to the internet.
//
//   On the server:  pane-server serve            (keeps the agents running)
//   On the laptop:  pane-server connect me@host  (opens Pane from the server)
const { execFileSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { homedir } = require("node:os");

const { DEFAULT_PORT, portProblem, hostProblem, openLink } = require("./pane-link.cjs");

const ROOT = join(__dirname, "..");
const HELP = `Pane server: agents that keep working when your laptop is closed.

  pane-server serve [--port ${DEFAULT_PORT}]
      Run on the computer that stays on. Starts Pane without a window.
      Chats that were running come back by themselves after a restart.

  pane-server service [--port ${DEFAULT_PORT}]
      Print a systemd user service that keeps "serve" running after you log
      out and after a reboot.

  pane-server connect <ssh-host> [--port ${DEFAULT_PORT}] [--no-open]
      Run on your laptop. Opens Pane from the server through SSH and
      reconnects by itself after the laptop wakes. <ssh-host> is whatever
      you pass to ssh, such as me@203.0.113.7 or a Host from ~/.ssh/config.
`;

function fail(message) { console.error(message); process.exit(1); }
function readPort(args) {
  const at = args.indexOf("--port");
  const inline = args.find(arg => arg.startsWith("--port="));
  const value = inline ? inline.slice(7) : at >= 0 ? args[at + 1] : process.env.PANE_SERVER_PORT || String(DEFAULT_PORT);
  if (portProblem(value)) fail(portProblem(value));
  return Number(value);
}

async function serve(args) {
  const port = readPort(args);
  const entry = join(ROOT, "dist", "electron", "server", "index.js");
  if (!existsSync(entry) || !existsSync(join(ROOT, "client", "dist", "index.html"))) {
    fail(`Pane is not built yet. Run this once in ${ROOT}:\n\n  npm install && npm run build\n`);
  }
  process.env.PORT = String(port);
  process.env.LAUNCH_CWD = process.env.LAUNCH_CWD || homedir();
  process.env.OPENUI_QUIET = args.includes("--verbose") ? "" : process.env.OPENUI_QUIET ?? "1";
  const actual = await require(entry).startServer();
  // The laptop forwards one known port. A different one would never be found.
  if (actual !== port) fail(`Port ${port} is already in use on this computer. Stop what is using it, or pick another with --port.`);
  console.log(`Pane is running here on port ${port}. Agents keep working while this stays up.

On your laptop, run:

  pane-server connect <you>@<this-computer>${port === DEFAULT_PORT ? "" : ` --port ${port}`}

Pane listens only on this computer; your laptop reaches it through SSH.
To keep it running after you log out: pane-server service
`);
  // The server's own handler saves the chats; here the process then ends.
  process.on("SIGINT", () => setTimeout(() => process.exit(0), 300));
}

function service(args) {
  const port = readPort(args);
  console.log(`# Save as ~/.config/systemd/user/pane-server.service, then run:
#   systemctl --user daemon-reload && systemctl --user enable --now pane-server
#   loginctl enable-linger "$USER"     # keeps it running after you log out
[Unit]
Description=Pane server (agents that keep working)
After=network-online.target

[Service]
ExecStart=${process.execPath} ${join(ROOT, "bin", "pane-server.cjs")} serve --port ${port}
WorkingDirectory=%h
Environment=SHELL=${process.env.SHELL || "/bin/bash"}
Environment=PATH=${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target`);
}

async function connect(args) {
  const port = readPort(args);
  const portValueAt = args.indexOf("--port") + 1;
  const host = args.find((arg, index) => !arg.startsWith("--") && !(portValueAt > 0 && index === portValueAt));
  if (!host) fail(`Say which computer to connect to, the way you would for ssh:\n\n  pane-server connect me@my-server\n`);
  if (hostProblem(host)) fail(hostProblem(host));

  let opened = false;
  console.log(`Connecting to Pane on ${host}…`);
  // The link itself (the ssh forward and its reconnects) is bin/pane-link.cjs.
  const link = openLink({ host, port, on: event => {
    if (event.state === "lost") console.log(`Connection lost. Trying again in ${Math.round(event.retryMs / 1000)}s…`);
    if (event.state !== "connected") return;
    console.log(`Connected. Pane from ${host} is at ${event.address}  (Ctrl+C to disconnect; the agents keep running)`);
    if (opened || args.includes("--no-open")) return;
    opened = true;
    try { execFileSync(process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open", [event.address], { stdio: "ignore" }); } catch { /* The address is printed above. */ }
  } });
  const stop = () => { link.stop(); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  const failure = await link.closed;
  if (failure) fail(failure);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "serve") serve(rest).catch(error => fail(error?.message || String(error)));
else if (command === "service") service(rest);
else if (command === "connect") connect(rest).catch(error => fail(error?.message || String(error)));
else { console.log(HELP); process.exit(command && command !== "help" && command !== "--help" ? 1 : 0); }
