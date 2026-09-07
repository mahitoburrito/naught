import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { resolve4 } from "dns/promises";
import { MultiplayerError } from "./multiplayerStore";

/** Only the isolated multiplayer gateway is eligible for this tunnel. */
export class MultiplayerTunnel {
  private child?: ChildProcess;
  private pending?: Promise<string>;
  private cancel?: () => void;
  origin = "";
  constructor(private port: () => number, private changed: (origin: string) => void) {}
  status() { return { active: !!this.origin, starting: !!this.pending, origin: this.origin }; }
  start(): Promise<string> {
    if (this.origin) return Promise.resolve(this.origin);
    if (this.pending) return this.pending;
    const binary = ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find(existsSync) || "cloudflared";
    this.pending = new Promise<string>((resolve, reject) => {
      const child = spawn(binary, ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${this.port()}`], { stdio: ["ignore", "pipe", "pipe"] });
      this.child = child;
      let settled = false, checking = false, output = "", origin = "";
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.cancel = undefined;
        if (error) { child.kill(); reject(error); }
        else { this.origin = origin; this.changed(origin); resolve(origin); }
      };
      const timer = setTimeout(() => finish(new MultiplayerError("Could not open a join link. Check the internet connection and try again.", 503)), 45000);
      this.cancel = () => finish(new MultiplayerError("Join link stopped", 409));
      const read = (data: Buffer) => {
        output = (output + data.toString()).slice(-16384);
        origin ||= output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0] || "";
        if (origin && output.includes("Registered tunnel connection") && !checking) {
          checking = true;
          // Do not hand a brand-new name to the browser before its DNS record
          // exists: some OS resolvers cache that first negative answer.
          void (async () => {
            while (!settled) {
              try { if ((await resolve4(new URL(origin).hostname)).length) { finish(); return; } } catch {}
              await new Promise(resolveWait => setTimeout(resolveWait, 1000));
            }
          })();
        }
      };
      child.stdout?.on("data", read); child.stderr?.on("data", read);
      child.on("error", () => finish(new MultiplayerError("Install cloudflared on the host to create a join link.", 503)));
      child.on("exit", () => {
        finish(new MultiplayerError("The join link stopped. Try opening it again.", 503));
        if (this.child !== child) return;
        this.child = undefined;
        if (this.origin) { this.origin = ""; this.changed(""); }
      });
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
  stop() {
    this.cancel?.(); this.child?.kill(); this.child = undefined;
    if (this.origin) { this.origin = ""; this.changed(""); }
  }
}
