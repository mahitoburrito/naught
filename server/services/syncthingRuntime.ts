import { execFile, fork, type ChildProcess } from "child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "fs";
import { join } from "path";
import { createServer } from "net";
import { promisify } from "util";
import { SHARED_EXCLUSIONS } from "./sharedItems";
import type { SyncPeer } from "./multiplayerDevices";

type Folder = { id: string; name: string; stagingPath: string; peers: SyncPeer[] };
export type SyncthingOptions = { binary: string; directory: string; loopbackOnly?: boolean; peerAddresses?: Record<string, string[]> };
const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer(); server.once("error", reject);
  server.listen(0, "127.0.0.1", () => { const port = (server.address() as { port: number }).port; server.close(error => error ? reject(error) : resolve(port)); });
});

/** One private, supervised engine, with no auto-accepted devices or folders.
 * Paths MUST be dedicated staging directories, never an arbitrary project root.
 * The caller supplies a fresh authorized plan at least every ten seconds. */
export class SyncthingRuntime {
  private child?: ChildProcess;
  private port = 0;
  private key = "";
  private busy = false;
  private log = "";
  deviceId = "";
  syncPort = 0;
  constructor(readonly options: SyncthingOptions) {}
  async start() {
    if (this.child) throw new Error("File sync is already running");
    const directory = this.options.directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700);
    if (!existsSync(join(directory, "config.xml"))) await promisify(execFile)(this.options.binary, ["generate", "--home", directory, "--no-port-probing"], { timeout: 15_000, maxBuffer: 256 * 1024 });
    this.port = await freePort(); this.syncPort ||= await freePort();
    let xml = readFileSync(join(directory, "config.xml"), "utf8");
    this.key = /<apikey>([^<]+)<\/apikey>/.exec(xml)?.[1] || "";
    if (!this.key) throw new Error("File sync did not create a private API key");
    // Generated XML is owned by our pinned engine; don't import the user's
    // existing Syncthing profile (or its default home-directory share).
    xml = xml.replace(/<folder\b[\s\S]*?<\/folder>/g, "");
    xml = xml.replace(/(<gui\b[\s\S]*?<address>)[^<]+(<\/address>)/, (_all, before, after) => `${before}127.0.0.1:${this.port}${after}`);
    const options = /<options>([\s\S]*?)<\/options>/.exec(xml)?.[1];
    if (!options) throw new Error("Unsupported file sync configuration");
    let next = options.replace(/<listenAddress>[^<]*<\/listenAddress>/g, "");
    const values: Record<string, string> = { startBrowser: "false", crashReportingEnabled: "false", urAccepted: "-1", autoUpgradeIntervalH: "0", reconnectionIntervalS: "1" };
    if (this.options.loopbackOnly) Object.assign(values, { globalAnnounceEnabled: "false", localAnnounceEnabled: "false", relaysEnabled: "false", natEnabled: "false" });
    for (const [name, value] of Object.entries(values)) {
      const tag = new RegExp(`<${name}>[^<]*<\\/${name}>`);
      next = tag.test(next) ? next.replace(tag, `<${name}>${value}</${name}>`) : next + `<${name}>${value}</${name}>`;
    }
    next += this.options.loopbackOnly ? `<listenAddress>tcp://127.0.0.1:${this.syncPort}</listenAddress>` : `<listenAddress>tcp://0.0.0.0:${this.syncPort}</listenAddress><listenAddress>quic://0.0.0.0:${this.syncPort}</listenAddress><listenAddress>dynamic+https://relays.syncthing.net/endpoint</listenAddress>`;
    xml = xml.replace(/<options>[\s\S]*?<\/options>/, `<options>${next}</options>`);
    writeFileSync(join(directory, "config.xml"), xml, { mode: 0o600 });
    const child = fork(join(__dirname, "syncthingWorker.js"), [this.options.binary, "serve", "--home", directory, "--no-browser", "--no-restart", "--no-upgrade", "--no-port-probing", "--paused"], { stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    this.child = child;
    const append = (data: Buffer) => { this.log = (this.log + data.toString()).slice(-8192); };
    child.stdout?.on("data", append); child.stderr?.on("data", append);
    let failure: Error | undefined;
    child.once("error", error => { failure = error; });
    child.once("exit", () => { if (this.child === child) this.child = undefined; });
    try {
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        if (failure || child.exitCode !== null) throw failure || new Error("File sync stopped during startup");
        try {
          this.deviceId = (await this.request("system/status")).myID;
          if (this.deviceId) {
            if (this.options.loopbackOnly && this.options.peerAddresses) this.options.peerAddresses[this.deviceId] = [`tcp://127.0.0.1:${this.syncPort}`];
            return;
          }
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("File sync did not start");
    } catch (error) { await this.stop(); throw error; }
  }
  async request(path: string, method = "GET", body?: unknown): Promise<any> {
    const response = await fetch(`http://127.0.0.1:${this.port}/rest/${path}`, { method, headers: { "X-API-Key": this.key, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`File sync request failed (${response.status})`);
    const text = await response.text(); return text ? JSON.parse(text) : null;
  }
  async apply(folders: Folder[]) {
    if (!this.child?.connected) throw new Error("File sync is stopped");
    if (this.busy) throw new Error("Another sync update is finishing");
    this.busy = true;
    try {
      const current: any[] = await this.request("config/folders");
      // Remove old grants before adding new ones. Removing config never deletes
      // a working copy or its content; a received copy cannot be recalled.
      for (const folder of current) if (!folders.some(value => value.id === folder.id)) await this.request(`config/folders/${encodeURIComponent(folder.id)}`, "DELETE");
      const wantedPeers = new Map(folders.flatMap(folder => folder.peers).map(peer => [peer.deviceId, peer]));
      const devices: any[] = await this.request("config/devices");
      for (const device of devices) if (device.deviceID !== this.deviceId && !wantedPeers.has(device.deviceID)) await this.request(`config/devices/${device.deviceID}`, "DELETE");
      const deviceDefault = await this.request("config/defaults/device");
      for (const peer of wantedPeers.values()) {
        const addresses = this.options.peerAddresses?.[peer.deviceId] || ["dynamic"];
        if (this.options.loopbackOnly && !this.options.peerAddresses?.[peer.deviceId]) throw new Error("Test peer has no loopback address");
        const old = devices.find(device => device.deviceID === peer.deviceId);
        if (!old || old.paused || old.autoAcceptFolders || old.introducer || JSON.stringify(old.addresses) !== JSON.stringify(addresses)) await this.request("config/devices", "POST", { ...deviceDefault, deviceID: peer.deviceId, name: peer.name, addresses, autoAcceptFolders: false, introducer: false, paused: false });
      }
      const defaults = await this.request("config/defaults/folder");
      for (const folder of folders) {
        if (!/^item-[a-f0-9-]{36}$/.test(folder.id)) throw new Error("Invalid shared item ID");
        const path = realpathSync(folder.stagingPath);
        // Ignores stay local and cannot be replaced by another device.
        const ignorePath = join(path, ".stignore"), ignores = SHARED_EXCLUSIONS.map(pattern => `(?i)${pattern}`).join("\n") + "\n";
        if (!existsSync(ignorePath) || readFileSync(ignorePath, "utf8") !== ignores) writeFileSync(ignorePath, ignores, { mode: 0o600 });
        const members = [this.deviceId, ...folder.peers.map(peer => peer.deviceId)].sort();
        const old = current.find(value => value.id === folder.id);
        if (old && !old.paused && old.path === path && JSON.stringify(old.devices.map((value: any) => value.deviceID).sort()) === JSON.stringify(members)) continue;
        await this.request("config/folders", "POST", { ...defaults, id: folder.id, label: folder.name, path, type: "sendreceive", paused: false, fsWatcherEnabled: true, fsWatcherDelayS: 1, rescanIntervalS: 300, maxConflicts: -1,
          devices: members.map(deviceID => ({ deviceID })), versioning: { ...defaults.versioning, type: "simple", params: { keep: "10" } } });
      }
      this.child?.send("permissions-current");
    } finally { this.busy = false; }
  }
  async stop() {
    const child = this.child;
    if (!child) return;
    if (child.connected) child.disconnect(); else child.kill("SIGTERM");
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      const timeout = setTimeout(() => { child.kill("SIGTERM"); resolve(); }, 6000);
      child.once("exit", () => { clearTimeout(timeout); resolve(); });
    });
    if (this.child === child) this.child = undefined;
  }
}
