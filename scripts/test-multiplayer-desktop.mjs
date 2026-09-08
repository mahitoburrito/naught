import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import WebSocket from "ws";
import { startMultiplayer } from "../dist/electron/server/multiplayer.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let n = 0; n < 100; n++) { if (await fn()) return; await sleep(100); } throw new Error("Timed out"); }
test("desktop canvas bridge keeps local terminals local and forwards authenticated multiplayer", { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "openui-mp-desktop-test-"));
  const dummy = { health: async () => ({ ready: true }), attach: async () => {}, create: async () => {}, close() {}, replay: () => "", input(_id, value) { this.written = value; }, resize() {}, remove: async () => {} };
  const multiplayer = await startMultiplayer({ port: 0, directory: join(directory, "accounts"), sandbox: dummy });
  const auth = await multiplayer.store.register({ token: await readFile(multiplayer.store.setupFile, "utf8"), name: "Desktop", username: "desktop", password: "desktop test password" }, true);
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening"); const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, ["dist/electron/server/index.js"], { env: { ...process.env, PORT: String(port), OPENUI_DATA_DIR: join(directory, "local"), OPENUI_CONTROL_DIR: join(directory, "control"), OPENUI_MULTIPLAYER_DIR: join(directory, "accounts"), OPENUI_MULTIPLAYER_PORT: String(multiplayer.port), LAUNCH_CWD: directory, OPENUI_QUIET: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = ""; child.stdout.on("data", c => logs += c); child.stderr.on("data", c => logs += c);
  const base = `http://localhost:${port}`, cookie = `openui_multiplayer=${auth.token}`;
  const sockets = []; let local;
  async function request(path, method = "GET", body, headers = {}) { return fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  async function connect(path) {
    const ws = new WebSocket(base.replace("http", "ws") + path, { headers: { Origin: base, Cookie: cookie } }); const messages = [];
    ws.on("message", data => messages.push(JSON.parse(data))); ws.on("error", () => {}); sockets.push(ws); await once(ws, "open"); return { ws, messages };
  }
  try {
    await until(async () => { try { return (await request("/api/config")).ok; } catch { return false; } });
    assert.equal((await request("/api/multiplayer/me")).status, 200);
    const report = join(directory, "report #1.txt"); await writeFile(report, "Only the selected report");
    const file = await (await request("/api/multiplayer/items/publish", "POST", { path: report, kind: "file" })).json();
    const contentPath = `/api/multiplayer/items/${file.id}/preview?path=${encodeURIComponent("report #1.txt")}`;
    const preview = await request(contentPath); assert.equal((await preview.json()).text, "Only the selected report", "desktop preserves the selected file query");
    assert.equal((await request(contentPath, "GET", undefined, { "If-None-Match": preview.headers.get("etag") })).status, 304);
    const created = await request("/api/multiplayer/sessions", "POST", { name: "Shared card", agent: "claude" }); assert.equal(created.status, 201); const remote = await created.json();
    assert.equal((await (await request("/api/multiplayer/sessions")).json()).length, 1);
    assert.equal((await (await request("/api/sessions")).json()).length, 0, "multiplayer is not imported as an unrestricted local terminal");
    const stream = await connect(`/ws?multiplayer=1&sessionId=${remote.id}`);
    await until(() => stream.messages.some(message => message.type === "ready"));
    stream.ws.send(JSON.stringify({ type: "takeControl" })); await sleep(50);
    stream.ws.send(JSON.stringify({ type: "input", data: "shared-input" })); await until(() => dummy.written === "shared-input");
    dummy.onOutput(remote.id, "shared-output"); await until(() => stream.messages.some(message => message.data === "shared-output"));
    const enabled = await request("/api/multiplayer/automation/local", "POST", { scopes: ["create"] }); assert.equal(enabled.status, 200);
    const identity = JSON.parse(await readFile(join(directory, "accounts", "tool-identity.json"), "utf8")); assert.equal(identity.userId, auth.user.id);
    local = await (await request("/api/sessions", "POST", { agentId: "shell", agentName: "Local shell", command: "", cwd: directory })).json();
    const terminal = await connect(`/ws?sessionId=${local.sessionId}`);
    terminal.ws.send(JSON.stringify({ type: "input", data: "printf 'local-bridge-ok\\n'\r" }));
    await until(() => terminal.messages.some(message => String(message.data).includes("local-bridge-ok")));
    const remoteList = await (await request("/api/multiplayer/sessions")).json();
    assert.ok(!remoteList.some(session => session.id === local.sessionId), "local session is not shared");
  } catch (error) { throw new Error(`${error.message}\n${logs}`); }
  finally {
    if (local?.sessionId) await request(`/api/sessions/${local.sessionId}`, "DELETE").catch(() => {});
    for (const socket of sockets) socket.terminate();
    child.kill("SIGTERM"); await once(child, "exit"); await multiplayer.close(); await rm(directory, { recursive: true, force: true });
  }
});
