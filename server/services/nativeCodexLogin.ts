import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { EventEmitter } from "events";
import { MultiplayerError } from "./multiplayerStore";

export type NativeLoginState = { state: "starting" | "sign-in" | "ready" | "failed" | "closed"; verificationUrl?: string; userCode?: string; error?: string };
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
const DOCKER = process.env.OPENUI_DOCKER || "docker";

/** Fixed native account methods only, in a login-only container. The local
 * renderer receives a one-time code, never a cached credential or raw RPC. */
export class NativeCodexLogin extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private sequence = 0;
  private buffer = "";
  private loginId?: string;
  private value: NativeLoginState = { state: "starting" };
  private started = false;
  private ended = false;
  constructor(private readonly options: { containerId: string; proxyIP: string; createProcess?: (args: string[]) => ChildProcessWithoutNullStreams }) {
    super();
    if (!/^[a-f0-9]{64}$/.test(options.containerId) || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(options.proxyIP) || options.proxyIP.split(".").some(n => Number(n) > 255)) throw new Error("Invalid native sign-in container");
  }
  snapshot() { return { ...this.value }; }
  private set(value: NativeLoginState) { this.value = value; this.emit("change", this.snapshot()); }
  private fail() {
    if (this.ended) return;
    this.set({ state: "failed", error: "Codex sign-in stopped. Try signing in again." });
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new MultiplayerError("Codex sign-in stopped", 409)); }
    this.pending.clear();
  }
  private request(method: string, params: object = {}) {
    if (!this.child || this.ended || this.value.state === "failed") return Promise.reject(new MultiplayerError("Reconnect native sign-in", 409));
    if (this.pending.size >= 8) return Promise.reject(new MultiplayerError("Native sign-in is busy", 409));
    return new Promise<any>((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new MultiplayerError("Native sign-in did not answer", 503)); }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  private async accountReady() {
    const account = await this.request("account/read", { refreshToken: false });
    if (this.ended) return false;
    if (account?.account && ["apiKey", "chatgpt"].includes(account.account.type)) { this.set({ state: "ready" }); return true; }
    return false;
  }
  async start() {
    if (this.started || this.ended) return this.snapshot();
    this.started = true;
    const proxy = `http://${this.options.proxyIP}:8080`;
    const args = ["exec", "-i", "--user=1000:1000", "--env=HOME=/home/node", "--env=CODEX_HOME=/home/node/.codex", `--env=HTTP_PROXY=${proxy}`, `--env=HTTPS_PROXY=${proxy}`, `--env=http_proxy=${proxy}`, `--env=https_proxy=${proxy}`, "--env=NO_PROXY=localhost,127.0.0.1", this.options.containerId, "codex", "app-server", "-c", 'cli_auth_credentials_store="file"', "--listen", "stdio://"];
    this.child = this.options.createProcess ? this.options.createProcess(args) : spawn(DOCKER, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child.on("error", () => this.fail()); this.child.on("exit", () => this.fail()); this.child.stdin.on("error", () => this.fail());
    // Drain diagnostics, but don't echo possible credentials or URLs into logs.
    this.child.stderr.on("data", () => {});
    this.child.stdout.on("data", bytes => {
      this.buffer += bytes.toString();
      if (Buffer.byteLength(this.buffer) > 1024 * 1024) { this.fail(); this.child?.kill(); return; }
      let end: number;
      while ((end = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        let message: any; try { message = JSON.parse(line); } catch { this.fail(); continue; }
        const pending = this.pending.get(message.id);
        if (pending) {
          clearTimeout(pending.timer); this.pending.delete(message.id);
          message.error ? pending.reject(new MultiplayerError("Codex could not finish sign-in", 409)) : pending.resolve(message.result);
        } else if (message.method === "account/login/completed" && message.params?.loginId === this.loginId && this.loginId) {
          if (message.params.success === true) void this.accountReady().then(ready => { if (!ready) this.fail(); }).catch(() => this.fail());
          else this.fail();
        }
      }
    });
    try {
      await this.request("initialize", { clientInfo: { name: "openui_local_sign_in", version: "1" }, capabilities: { experimentalApi: true } });
      if (this.ended) return this.snapshot();
      this.child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
      if (await this.accountReady() || this.ended) return this.snapshot();
      const login = await this.request("account/login/start", { type: "chatgptDeviceCode" });
      if (this.ended) return this.snapshot();
      const url = new URL(login?.verificationUrl);
      if (login.type !== "chatgptDeviceCode" || typeof login.loginId !== "string" || !login.loginId || login.loginId.length > 256 || typeof login.userCode !== "string" || !/^[A-Za-z0-9-]{4,32}$/.test(login.userCode) || url.protocol !== "https:" || url.hostname !== "auth.openai.com" || url.username || url.password || url.port || url.hash || url.href.length > 2048) throw new Error("Invalid native sign-in response");
      this.loginId = login.loginId;
      this.set({ state: "sign-in", verificationUrl: url.href, userCode: login.userCode });
      return this.snapshot();
    } catch { this.fail(); return this.snapshot(); }
  }
  async close() {
    if (this.ended) return;
    if (this.loginId && this.child && this.value.state === "sign-in") {
      // Fire the native cancellation before closing the input. Cleanup of the
      // exact login-only container remains the controller's final guarantee.
      this.child.stdin.write(JSON.stringify({ id: ++this.sequence, method: "account/login/cancel", params: { loginId: this.loginId } }) + "\n");
    }
    this.ended = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new MultiplayerError("Native sign-in cancelled", 409)); }
    this.pending.clear();
    this.child?.stdin.end();
    this.set({ state: "closed" });
  }
}
