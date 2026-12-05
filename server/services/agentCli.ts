import { chmodSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { getDataDir } from "./persistence";

/**
 * The `pane` command agents type in their own shell. It is a tiny launcher
 * in a folder put first on each agent's PATH.
 */
let agentBin: string | null | undefined;
export function agentBinDir(): string | null {
  if (agentBin !== undefined) return agentBin;
  try {
    const script = process.env.PANE_CLI_SCRIPT || join(__dirname, "..", "..", "..", "bin", "pane.cjs");
    const directory = join(getDataDir(), "agent-bin");
    mkdirSync(directory, { recursive: true });
    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const launcher = join(directory, "pane");
    writeFileSync(launcher, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(script)} "$@"\n`);
    chmodSync(launcher, 0o755);
    agentBin = directory;
  } catch { agentBin = null; }
  return agentBin;
}
/** PATH for an agent's shell, with `pane` on it. */
export function agentPath(): string {
  const directory = agentBinDir();
  const path = process.env.PATH || "";
  return directory ? `${directory}${process.platform === "win32" ? ";" : ":"}${path}` : path;
}
