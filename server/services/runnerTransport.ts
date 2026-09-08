import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import WebSocket, { WebSocketServer } from "ws";
import { MultiplayerError } from "./multiplayerStore";
import { RunnerDevices, type RunnerDevice } from "./runnerDevices";
import { exact, invokeRunner, packUpload, runnerCall, runnerResult, unpackImage, RUNNER_WIRE_MAX, type RunnerMethod } from "./runnerWire";
import { syncOrigin } from "./sharedSyncClient";
import type { SessionRunnerCoordinator, SessionRunnerHost } from "./sessionRunnerCoordinator";

export const RUNNER_SOCKET_PATH = "/ws/runner-device";
export const runnerHostId = (deviceId: string) => `device-${deviceId}`;
type Pending = { method: RunnerMethod; resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Link = { ws: WebSocket; token: string; device: RunnerDevice; pending: Map<string, Pending>; alive: boolean };
const unavailable = () => new MultiplayerError("Reconnect the computer running this session", 503);
const allowedStatus = [400, 403, 404, 409, 429, 503];

/** Gateway side. Devices dial out; no public listening port, SSH credential or
 * remote executor URL is accepted. Only the coordinator can create calls. */
export class RunnerTransportHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: RUNNER_WIRE_MAX, perMessageDeflate: false });
  private readonly links = new Map<string, Link>();
  private readonly hosts = new Map<string, SessionRunnerHost>();
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;
  constructor(readonly devices: RunnerDevices, private readonly coordinator: SessionRunnerCoordinator, private readonly timeout = 60_000) {
    for (const device of devices.all()) this.register(device);
    this.timer = setInterval(() => {
      this.revalidate();
      for (const link of this.links.values()) {
        if (!link.alive) { link.ws.terminate(); continue; }
        link.alive = false; if (link.ws.readyState === WebSocket.OPEN) link.ws.ping();
      }
    }, 10_000); this.timer.unref();
  }
  register(device: RunnerDevice) {
    const id = runnerHostId(device.id);
    if (this.hosts.has(id)) return this.hosts.get(id)!;
    const call = (method: RunnerMethod, args: any[]) => this.call(device.id, method, args);
    const host: SessionRunnerHost = {
      id, name: device.name, userId: device.userId, available: () => this.online(device.id),
      ...(device.kind === "source" ? { receiving: false, localSource: true } : {}),
      checkpoint: (...args) => call("checkpoint", args), stage: (...args) => call("stage", args),
      retire: (...args) => call("retire", args), restore: (...args) => call("restore", args),
      discard: (...args) => call("discard", args), activate: (...args) => call("activate", args),
      state: (...args) => call("state", args), messages: (...args) => call("messages", args),
      prompt: (...args) => call("prompt", args), pause: (...args) => call("pause", args),
      image: async (...args) => { const result = await call("image", args); return new Response(new Uint8Array(unpackImage(result)), { headers: { "Content-Type": result.type } }); },
      upload: async (binding, body) => call("upload", [binding, await packUpload(body)]),
    };
    this.coordinator.register(host); this.hosts.set(id, host); return host;
  }
  online(id: string) {
    const link = this.links.get(id);
    return !this.closed && !!link && link.ws.readyState === WebSocket.OPEN && this.devices.authenticate(link.token)?.id === id;
  }
  revalidate() {
    for (const link of this.links.values()) if (this.devices.authenticate(link.token)?.id !== link.device.id) this.drop(link);
  }
  private drop(link: Link) {
    if (this.links.get(link.device.id) === link) this.links.delete(link.device.id);
    for (const pending of link.pending.values()) { clearTimeout(pending.timer); pending.reject(unavailable()); }
    link.pending.clear(); link.ws.terminate();
  }
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, expected: string | null) {
    const url = new URL(req.url || "/", "http://localhost");
    const token = /^Bearer (our_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || "")?.[1];
    const device = this.devices.authenticate(token);
    if (this.closed || !expected || req.headers.origin !== expected || url.pathname !== RUNNER_SOCKET_PATH || url.search || req.headers.cookie || !device || this.links.has(device.id) || this.links.size >= 64) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    this.register(device);
    this.wss.handleUpgrade(req, socket, head, ws => {
      const link: Link = { ws, device, token: token!, pending: new Map(), alive: true }; this.links.set(device.id, link);
      ws.on("error", () => this.drop(link)); ws.on("close", () => this.drop(link));
      ws.on("pong", () => { link.alive = true; });
      ws.on("message", (raw, binary) => {
        try {
          if (binary || this.links.get(device.id) !== link || this.devices.authenticate(link.token)?.id !== device.id) throw unavailable();
          const value = JSON.parse(raw.toString());
          if (!(exact(value, ["type", "id", "result"]) && value.type === "result" || exact(value, ["type", "id", "error"]) && value.type === "error")) throw unavailable();
          const pending = link.pending.get(value.id);
          if (!pending) throw unavailable(); // A device cannot publish unsolicited commands or data.
          if (value.type === "error") {
            if (!exact(value.error, ["message", "status"]) || typeof value.error.message !== "string" || value.error.message.length > 500 || !allowedStatus.includes(value.error.status)) throw unavailable();
            clearTimeout(pending.timer); link.pending.delete(value.id);
            pending.reject(new MultiplayerError(value.error.message, value.error.status));
          } else {
            const result = runnerResult(pending.method, value.result);
            clearTimeout(pending.timer); link.pending.delete(value.id); pending.resolve(result);
          }
        } catch { this.drop(link); }
      });
      ws.send(JSON.stringify({ type: "ready", hostId: runnerHostId(device.id), userId: device.userId }));
    });
  }
  private call(deviceId: string, method: RunnerMethod, args: any[]) {
    const link = this.links.get(deviceId);
    if (!link || !this.online(deviceId)) return Promise.reject(unavailable());
    const call = runnerCall({ type: "call", id: randomUUID(), method, args }, runnerHostId(deviceId));
    if (link.pending.size >= 8 || link.ws.bufferedAmount > RUNNER_WIRE_MAX) return Promise.reject(new MultiplayerError("This computer is busy. Try again shortly.", 429));
    const bytes = JSON.stringify(call);
    if (Buffer.byteLength(bytes) > RUNNER_WIRE_MAX) return Promise.reject(new MultiplayerError("Session transfer is too large", 400));
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Close this channel; don't replay an ambiguous prompt or treat a lost
        // retire reply as proof of stop. Move retries keep their durable IDs.
        this.drop(link);
      }, this.timeout); timer.unref();
      link.pending.set(call.id, { method, resolve, reject, timer });
      link.ws.send(bytes, error => { if (error) this.drop(link); });
    });
  }
  close() { this.closed = true; clearInterval(this.timer); for (const link of this.links.values()) this.drop(link); this.wss.close(); }
}

/** Desktop side. The caller supplies a trusted local adapter whose project and
 * login are chosen locally. Reconnect preserves that adapter and its journal.
 * A connection loss never automatically repeats a command or starts an agent. */
export class RunnerDeviceClient extends EventEmitter {
  private ws?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setInterval>;
  private stopped = true;
  private delay = 500;
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly url: string;
  constructor(private readonly options: { origin: string; token: string; host: SessionRunnerHost }) {
    super();
    const origin = syncOrigin(options.origin);
    if (!/^our_[A-Za-z0-9_-]{43}$/.test(options.token) || !/^device-[a-f0-9-]{36}$/.test(options.host.id)) throw new Error("Invalid private runner connection");
    const url = new URL(RUNNER_SOCKET_PATH, origin); url.protocol = url.protocol === "https:" ? "wss:" : "ws:"; this.url = url.href;
  }
  start() { if (!this.stopped) return; this.stopped = false; this.connect(); }
  private connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url, { headers: { Origin: syncOrigin(this.options.origin), Authorization: `Bearer ${this.options.token}` }, followRedirects: false, handshakeTimeout: 10_000, maxPayload: RUNNER_WIRE_MAX, perMessageDeflate: false });
    this.ws = ws; let ready = false, seen = new Set<string>(), pending = 0, heard = Date.now();
    const current = () => !this.stopped && this.ws === ws && ws.readyState === WebSocket.OPEN;
    const watchdog = setInterval(() => { if (Date.now() - heard > 30_000) ws.terminate(); }, 10_000); watchdog.unref(); this.watchdog = watchdog;
    ws.on("ping", () => { heard = Date.now(); });
    ws.on("error", () => {});
    ws.on("close", () => {
      clearInterval(watchdog);
      if (this.ws !== ws) return;
      this.ws = undefined; this.emit("disconnected");
      if (!this.stopped) { this.retry = setTimeout(() => this.connect(), this.delay); this.retry.unref(); this.delay = Math.min(this.delay * 2, 10_000); }
    });
    ws.on("message", (raw, binary) => {
      try {
        if (!current() || binary) throw unavailable();
        const value = JSON.parse(raw.toString()); heard = Date.now();
        if (!ready) {
          if (!exact(value, ["type", "hostId", "userId"]) || value.type !== "ready" || value.hostId !== this.options.host.id || value.userId !== this.options.host.userId) throw unavailable();
          ready = true; this.delay = 500; this.emit("connected"); return;
        }
        const call = runnerCall(value, this.options.host.id), runnerId = call.args[0].runnerId;
        if (seen.has(call.id) || seen.size >= 4096 || pending >= 8) throw unavailable();
        seen.add(call.id); pending++;
        const previous = this.tails.get(runnerId) || Promise.resolve();
        const work = previous.catch(() => {}).then(async () => {
          // A queued call from an old socket cannot execute after reconnection.
          if (!current()) throw unavailable();
          return invokeRunner(this.options.host, call);
        });
        this.tails.set(runnerId, work);
        void work.then(result => this.reply(ws, { type: "result", id: call.id, result }), error => this.reply(ws, { type: "error", id: call.id, error: { message: String(error.message || "Computer action failed").slice(0, 500), status: allowedStatus.includes(error.status) ? error.status : 503 } })).finally(() => { pending--; if (this.tails.get(runnerId) === work) this.tails.delete(runnerId); }).catch(() => {});
      } catch { ws.terminate(); }
    });
  }
  private reply(ws: WebSocket, value: unknown) {
    if (this.stopped || this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
    const bytes = JSON.stringify(value);
    if (Buffer.byteLength(bytes) > RUNNER_WIRE_MAX || ws.bufferedAmount > RUNNER_WIRE_MAX) { ws.terminate(); return; }
    ws.send(bytes, error => { if (error) ws.terminate(); });
  }
  close() { this.stopped = true; clearTimeout(this.retry); clearInterval(this.watchdog); this.ws?.terminate(); this.ws = undefined; }
}
