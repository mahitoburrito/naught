// Opt-in live network check. Publishes only a disposable account service with
// dummy sessions, then closes the link and removes its accounts.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { startMultiplayer } from "../dist/electron/server/multiplayer.js";

test("temporary HTTPS link protects accounts and carries an authorized terminal", { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "openui-mp-tunnel-test-"));
  const sandbox = { health: async () => ({ ready: true }), create: async () => {}, attach: async () => {}, replay: () => "", close() {}, remove: async () => {}, input() {}, resize() {} };
  const runtime = await startMultiplayer({ port: 0, directory, sandbox });
  const local = `http://localhost:${runtime.port}`;
  let ws;
  try {
    const password = randomBytes(32).toString("base64url");
    const owner = await runtime.store.register({ token: await readFile(runtime.store.setupFile, "utf8"), username: "host-test", name: "Host test", password }, true);
    const cookie = `openui_multiplayer=${owner.token}`;
    const result = await fetch(local + "/api/multiplayer/connection", { method: "POST", headers: { Origin: local, Cookie: cookie } });
    assert.equal(result.status, 200, await result.clone().text());
    const { origin } = await result.json();
    assert.match(origin, /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/);
    let ready;
    for (let i = 0; i < 30; i++) {
      try { ready = await fetch(origin + "/api/multiplayer/status", { signal: AbortSignal.timeout(3000) }); if (ready.ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert.equal(ready?.status, 200, "public gateway becomes reachable");
    assert.equal((await fetch(origin + "/api/multiplayer/sessions")).status, 401);
    const login = await fetch(origin + "/api/multiplayer/login", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ username: "host-test", password }) });
    assert.equal(login.status, 200, await login.clone().text());
    const setCookie = login.headers.get("set-cookie"); assert.match(setCookie, /secure/i); assert.match(setCookie, /httponly/i);
    const publicCookie = setCookie.split(";")[0];
    assert.equal((await fetch(origin + "/api/files/read?path=/etc/passwd", { headers: { Cookie: publicCookie } })).status, 404);
    assert.equal((await fetch(origin + "/api/multiplayer/sessions", { method: "POST", headers: { Cookie: publicCookie, Origin: "https://evil.test", "Content-Type": "application/json" }, body: "{}" })).status, 403);
    const created = await fetch(origin + "/api/multiplayer/sessions", { method: "POST", headers: { Cookie: publicCookie, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Disposable test", agent: "claude" }) });
    assert.equal(created.status, 201); const { id } = await created.json();
    ws = new WebSocket(`${origin.replace("https", "wss")}/ws?sessionId=${id}`, { headers: { Cookie: publicCookie, Origin: origin } });
    const messages = []; ws.on("message", data => messages.push(JSON.parse(data))); ws.on("error", () => {});
    await once(ws, "open");
    for (let i = 0; i < 50 && !messages.some(m => m.type === "ready"); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(messages.some(m => m.type === "ready"));
    const closed = once(ws, "close");
    assert.equal((await fetch(local + "/api/multiplayer/connection", { method: "DELETE", headers: { Origin: local, Cookie: cookie } })).status, 200);
    await closed; assert.equal(runtime.store.state.publicOrigin, undefined);
  } finally { ws?.terminate(); await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});
