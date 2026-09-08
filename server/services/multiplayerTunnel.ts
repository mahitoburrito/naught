import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { resolve4 } from "dns/promises";
import { MultiplayerError } from "./multiplayerStore";
import { readFixedLink, saveFixedLink, fixedLinkRuntime, type FixedMultiplayerLink } from "./fixedMultiplayerLink";

export type MultiplayerTunnelOptions = { directory?: string; binary?: string; pollMs?: number; retryMs?: number; connectTimeoutMs?: number; stopTimeoutMs?: number };

/** Only the isolated multiplayer gateway is eligible for this tunnel. */
export class MultiplayerTunnel {
  private child?: ChildProcess;
  private pending?: Promise<string>;
  private cancel?: () => void;
  private fixed?: FixedMultiplayerLink;
  private signature = "";
  private configurationError = false;
  private ready = false;
  private closed = false;
  private watcher?: ReturnType<typeof setInterval>;
  private retryAt = 0;
  private failures = 0;
  private killTimer?: ReturnType<typeof setTimeout>;
  origin = "";
  constructor(private port: () => number, private changed: (origin: string) => void, private options: MultiplayerTunnelOptions = {}) {}
  status() { return { active: this.ready, starting: !!this.pending, origin: this.origin, fixed: !!this.fixed || this.configurationError, address: this.fixed ? `https://${this.fixed.hostname}` : undefined, reconnecting: !!this.fixed?.enabled && !this.ready, ...(this.configurationError ? { error: "The saved remote link needs attention on its host computer." } : {}) }; }
  private address(origin: string) { if (this.origin !== origin) { this.origin = origin; this.changed(origin); } }
  private refreshConfiguration() {
    if (!this.options.directory) return;
    try {
      const config = readFixedLink(this.options.directory), signature = config ? JSON.stringify(config) : "";
      if (signature !== this.signature || this.configurationError) {
        this.halt(true); this.fixed = config; this.signature = signature;
        this.retryAt = 0; this.failures = 0;
      }
      this.configurationError = false;
    } catch {
      // Never silently replace a broken permanent link with a temporary one.
      this.configurationError = true; this.halt(true);
    }
  }
  /** Called after the gateway has its actual port. A saved link follows app
   * restarts and retries a crashed connector without a new invite or address. */
  watch() {
    if (this.watcher || this.closed || !this.options.directory) return;
    const tick = () => {
      this.refreshConfiguration();
      if (!this.configurationError && this.fixed?.enabled && !this.child && !this.pending && Date.now() >= this.retryAt) void this.start().catch(() => {});
    };
    tick(); this.watcher = setInterval(tick, this.options.pollMs || 2000); this.watcher.unref();
  }
  async start(): Promise<string> {
    if (this.closed) return Promise.reject(new MultiplayerError("OpenUI is closing", 503));
    this.refreshConfiguration();
    if (this.configurationError) return Promise.reject(new MultiplayerError("Fix the saved remote link on its host computer", 503));
    if (this.fixed && !this.fixed.enabled) {
      this.fixed = saveFixedLink(this.options.directory!, { ...this.fixed, enabled: true }); this.signature = JSON.stringify(this.fixed);
    }
    if (this.ready && this.origin) return Promise.resolve(this.origin);
    if (this.pending) return this.pending;
    if (this.child) return Promise.reject(new MultiplayerError("The remote link is reconnecting. Try again shortly.", 503));
    const binary = this.options.binary || ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find(existsSync) || "cloudflared";
    const fixed = this.fixed;
    const args = fixed ? ["tunnel", "--config", fixedLinkRuntime(this.options.directory!, fixed, this.port()), "--no-autoupdate", "--protocol", "http2", "run", fixed.credentials.TunnelID] : ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${this.port()}`];
    const env = { ...process.env };
    // Account-wide tokens and an unrelated shell's tunnel options must never
    // override this app's locally scoped route or enter connector arguments.
    for (const key of Object.keys(env)) if (key.startsWith("TUNNEL_") || key.startsWith("CF_") || key.startsWith("CLOUDFLARE_")) delete env[key];
    this.pending = new Promise<string>((resolve, reject) => {
      const child = spawn(binary, args, { env, stdio: ["ignore", "pipe", "pipe"] });
      this.child = child;
      let settled = false, checking = false, output = "", origin = fixed ? `https://${fixed.hostname}` : "";
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.cancel = undefined;
        if (error) { this.stopConnector(child); reject(error); }
        else { this.ready = true; this.failures = 0; this.address(origin); resolve(origin); }
      };
      const timer = setTimeout(() => finish(new MultiplayerError("Could not open a join link. Check the internet connection and try again.", 503)), this.options.connectTimeoutMs || 45000);
      this.cancel = () => finish(new MultiplayerError("Join link stopped", 409));
      const read = (data: Buffer) => {
        output = (output + data.toString()).slice(-16384);
        origin ||= output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0] || "";
        if (origin && output.includes("Registered tunnel connection") && !checking) {
          checking = true;
          if (fixed) { finish(); return; }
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
      child.on("error", () => {
        finish(new MultiplayerError("Install cloudflared on the host to create a join link.", 503));
        if (this.child === child) { clearTimeout(this.killTimer); this.killTimer = undefined; this.child = undefined; this.ready = false; this.retryAt = Date.now() + 30000; }
      });
      child.on("exit", () => {
        finish(new MultiplayerError("The join link stopped. Try opening it again.", 503));
        if (this.child !== child) return;
        clearTimeout(this.killTimer); this.killTimer = undefined; this.child = undefined; this.ready = false;
        this.retryAt = Date.now() + Math.min((this.options.retryMs || 1000) * 2 ** this.failures++, 30000);
        if (!this.fixed?.enabled) this.address("");
      });
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
  stop() {
    this.refreshConfiguration();
    if (this.fixed && !this.configurationError) { this.fixed = saveFixedLink(this.options.directory!, { ...this.fixed, enabled: false }); this.signature = JSON.stringify(this.fixed); }
    this.halt(true);
  }
  private stopConnector(child: ChildProcess) {
    child.kill();
    if (this.child === child && !this.killTimer) {
      this.killTimer = setTimeout(() => { if (this.child === child) child.kill("SIGKILL"); }, this.options.stopTimeoutMs || 3000);
      this.killTimer.unref();
    }
  }
  private halt(clearAddress: boolean) { this.ready = false; this.cancel?.(); if (this.child) this.stopConnector(this.child); if (clearAddress) this.address(""); }
  close() { this.closed = true; clearInterval(this.watcher); this.halt(!this.fixed?.enabled); }
}
