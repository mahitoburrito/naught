#!/usr/bin/env node

"use strict";

const { existsSync, statSync } = require("fs");
const { resolve } = require("path");

const PORT_RANGE_START = Number(process.env.OPENUI_SERVER_PORT) || 6968;
const PORT_RANGE_SPAN = process.env.OPENUI_SERVER_PORT ? 1 : 10;

// The server binds 127.0.0.1 on the first free port at or above 6968 and the
// control record does not carry it, so discovery probes the same range the
// server walks.
async function findServerPort() {
  for (let i = 0; i < PORT_RANGE_SPAN; i++) {
    const port = PORT_RANGE_START + i;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/config`, {
        signal: AbortSignal.timeout(500),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && typeof data.dataDir === "string") return port;
    } catch {
      // Nothing listening on this port; keep walking the range.
    }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "help") {
    process.stdout.write(
      "Usage: openui-md <file.md> [more.md ...]\n" +
      "Opens markdown files in the running OpenUI's markdown viewer.\n",
    );
    process.exit(args.length === 0 ? 1 : 0);
  }

  const paths = args.map((arg) => resolve(arg));
  for (const path of paths) {
    if (!existsSync(path) || !statSync(path).isFile()) {
      process.stderr.write(`openui-md: not a file: ${path}\n`);
      process.exit(1);
    }
  }

  const port = await findServerPort();
  if (port === null) {
    process.stderr.write(
      `openui-md: no running OpenUI server found on 127.0.0.1:${PORT_RANGE_START}-${PORT_RANGE_START + PORT_RANGE_SPAN - 1}\n`,
    );
    process.exit(1);
  }

  for (const path of paths) {
    const res = await fetch(`http://127.0.0.1:${port}/api/files/open-markdown`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`openui-md: ${data.error || `HTTP ${res.status}`}: ${path}\n`);
      process.exit(1);
    }
    process.stdout.write(`opened ${data.path}\n`);
  }
}

main().catch((error) => {
  process.stderr.write(`openui-md: ${error && error.message ? error.message : String(error)}\n`);
  process.exit(1);
});
