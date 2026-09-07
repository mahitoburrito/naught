import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import WebSocket from "ws";
import { startMultiplayer } from "../dist/electron/server/multiplayer.js";
import { MultiplayerStore } from "../dist/electron/server/services/multiplayerStore.js";
import proxy from "../resources/multiplayer/proxy.cjs";

class Sandbox {
  created = []; writes = []; resizes = [];
  async health() { return { ready: true }; }
  async create(id, prefs) { this.created.push({ id, prefs }); }
  async attach() {} replay() { return ""; } close() {}
  input(id, data) { this.writes.push({ id, data }); }
  resize(id, cols, rows) { this.resizes.push({ id, cols, rows }); }
  async remove() {}
  async pause() {}
}
const pause = () => new Promise(resolve => setTimeout(resolve, 40));
test("accounts, privacy, sharing and live revocation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openui-multiplayer-test-"));
  const sandbox = new Sandbox();
  const runtime = await startMultiplayer({ port: 0, directory, sandbox });
  const base = `http://localhost:${runtime.port}`;
  const sockets = [];
  async function request(path, { method = "GET", body, cookie, origin = base, host } = {}) {
    return fetch(base + "/api/multiplayer" + path, { method, headers: { Origin: origin, ...(host ? { Host: host } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  }
  async function register(token, name, path = "/accept") {
    const response = await request(path, { method: "POST", body: { token, name, username: name.toLowerCase(), password: "a long test password!" } });
    assert.equal(response.status, 200, await response.clone().text());
    return { cookie: response.headers.get("set-cookie").split(";")[0], ...(await response.json()) };
  }
  async function invite(actor, name) {
    const response = await request("/invites", { method: "POST", cookie: actor.cookie, body: { name } });
    assert.equal(response.status, 201); return response.json();
  }
  async function create(actor, userId) {
    const response = await request("/sessions", { method: "POST", cookie: actor.cookie, body: { name: "Private task", agent: "claude", userId } });
    assert.equal(response.status, 201, await response.clone().text()); return response.json();
  }
  async function connect(actor, id) {
    const ws = new WebSocket(base.replace("http", "ws") + `/ws?sessionId=${id}`, { headers: { Cookie: actor.cookie, Origin: base } });
    const messages = []; ws.on("message", data => messages.push(JSON.parse(data)));
    sockets.push(ws); await once(ws, "open"); await pause(); return { ws, messages };
  }
  async function deniedSocket(actor, id) {
    const ws = new WebSocket(base.replace("http", "ws") + `/ws?sessionId=${id}`, { headers: { Cookie: actor.cookie, Origin: base } });
    ws.on("error", () => {});
    const status = await new Promise(resolve => ws.on("unexpected-response", (_req, res) => { resolve(res.statusCode); ws.terminate(); }));
    assert.equal(status, 403);
  }
  try {
    assert.equal((await request("/sessions")).status, 401);
    assert.equal((await request("/status", { origin: "https://evil.test" })).status, 403);
    const badHost = await new Promise(resolve => { const req = httpRequest(base + "/api/multiplayer/status", { headers: { Host: "evil.test" } }, res => { res.resume(); resolve(res.statusCode); }); req.end(); });
    assert.equal(badHost, 403);
    const setup = await readFile(join(directory, "setup-key"), "utf8");
    const ash = await register(setup, "Ash", "/setup");
    assert.match(ash.cookie, /openui_multiplayer=/);
    const invitation = await invite(ash, "Mahit");
    const mahit = await register(invitation.token, "Mahit");
    assert.equal((await request("/connection", { method: "POST", cookie: mahit.cookie })).status, 403, "only the host can publish a join link");
    assert.equal((await request("/accept", { method: "POST", body: { token: invitation.token, name: "Replay", username: "replay", password: "a long test password!" } })).status, 403);
    const third = await invite(ash, "Guest"); const guest = await register(third.token, "Guest");
    const prefs = { theme: "dark", fontSize: 19, instructions: "Only Mahit sees this preference", model: "sonnet" };
    assert.equal((await request("/preferences", { method: "PUT", cookie: mahit.cookie, body: prefs })).status, 200);
    assert.equal((await (await request("/me", { cookie: ash.cookie })).json()).preferences.theme, "light");
    assert.ok(!(await (await request("/members", { cookie: ash.cookie })).text()).includes(prefs.instructions));
    const privateAsh = await create(ash);
    assert.deepEqual(await (await request("/sessions", { cookie: mahit.cookie })).json(), []);
    await deniedSocket(mahit, privateAsh.id);
    const forMahit = await create(ash, mahit.user.id);
    assert.equal(forMahit.canAccess, false);
    assert.equal(sandbox.created.at(-1).prefs.instructions, prefs.instructions);
    assert.equal((await (await request("/sessions", { cookie: ash.cookie })).json()).length, 1, "host cannot list member private sessions");
    await deniedSocket(ash, forMahit.id);
    await request("/layout", { method: "PUT", cookie: mahit.cookie, body: { positions: { [forMahit.id]: { x: 400, y: 240 }, [privateAsh.id]: { x: 1, y: 1 } } } });
    const layout = (await (await request("/me", { cookie: mahit.cookie })).json()).layout;
    assert.deepEqual(layout, { [forMahit.id]: { x: 400, y: 240 } });
    assert.deepEqual((await (await request("/me", { cookie: ash.cookie })).json()).layout, {});
    const issued = await (await request("/automation", { method: "POST", cookie: ash.cookie, body: { scopes: ["create"] } })).json();
    const toolRequest = (path, method = "GET", body) => fetch(`${base}/api/multiplayer${path}`, { method, headers: { Authorization: `Bearer ${issued.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    assert.equal((await toolRequest("/sessions")).status, 200);
    assert.equal((await toolRequest(`/sessions/${privateAsh.id}/shares/${mahit.user.id}`, "PUT", { permission: "control" })).status, 403, "sharing switched off for this agent");
    assert.equal((await toolRequest("/automation", "POST", { scopes: ["share"] })).status, 403, "agent cannot broaden its own permissions");
    assert.equal((await toolRequest("/invites", "POST", { name: "Stranger" })).status, 403);
    assert.equal((await toolRequest("/connection", "POST")).status, 403, "agent tools cannot publish the host");
    const identity = join(directory, "test-tool-identity.json");
    await writeFile(identity, JSON.stringify({ origin: base, token: issued.token }), { mode: 0o600 });
    const cli = await promisify(execFile)(process.execPath, ["bin/openui-control.js", "multiplayer", "session.list"], { env: { ...process.env, OPENUI_MULTIPLAYER_IDENTITY: identity } });
    const listed = JSON.parse(cli.stdout).data;
    assert.deepEqual(listed.map(item => item.id), [privateAsh.id], "real CLI obeys session visibility");
    await request("/automation", { method: "DELETE", cookie: ash.cookie });
    assert.equal((await toolRequest("/sessions")).status, 401, "turning agent access off revokes old keys");
    assert.equal((await request(`/sessions/${privateAsh.id}/shares/${guest.user.id}`, { method: "PUT", cookie: mahit.cookie, body: { permission: "control" } })).status, 404);
    assert.equal((await request(`/sessions/${privateAsh.id}/shares/${mahit.user.id}`, { method: "PUT", cookie: ash.cookie, body: { permission: "view" } })).status, 200);
    const viewer = await connect(mahit, privateAsh.id);
    viewer.ws.send(JSON.stringify({ type: "input", data: "bad\r" })); await pause(); assert.equal(sandbox.writes.length, 0);
    sandbox.onOutput(privateAsh.id, "shared output"); await pause(); assert.ok(viewer.messages.some(m => m.data === "shared output"));
    assert.deepEqual(await (await request("/sessions", { cookie: guest.cookie })).json(), []);
    await deniedSocket(guest, privateAsh.id);
    await request(`/sessions/${privateAsh.id}/shares/${mahit.user.id}`, { method: "PUT", cookie: ash.cookie, body: { permission: "control" } });
    viewer.ws.send(JSON.stringify({ type: "takeControl" })); await pause();
    viewer.ws.send(JSON.stringify({ type: "input", data: "allowed\r" })); await pause(); assert.equal(sandbox.writes.at(-1).data, "allowed\r");
    const host = await connect(ash, privateAsh.id); host.ws.send(JSON.stringify({ type: "takeControl" })); await pause();
    const writesBeforePause = sandbox.writes.length;
    await request(`/sessions/${privateAsh.id}`, { method: "PATCH", cookie: ash.cookie, body: { paused: true } });
    host.ws.send(JSON.stringify({ type: "input", data: "paused-input" })); await pause();
    assert.equal(sandbox.writes.length, writesBeforePause, "paused sessions reject live input");
    await request(`/sessions/${privateAsh.id}`, { method: "PATCH", cookie: ash.cookie, body: { paused: false } });
    viewer.ws.send(JSON.stringify({ type: "resize", cols: 400, rows: 200 })); await pause(); assert.equal(sandbox.resizes.length, 0, "only the controlling connection resizes");
    const closed = once(viewer.ws, "close");
    await request(`/sessions/${privateAsh.id}/shares/${mahit.user.id}`, { method: "DELETE", cookie: ash.cookie });
    assert.equal((await closed)[0], 1008);
    await deniedSocket(mahit, privateAsh.id);
    const realRemove = sandbox.remove;
    sandbox.remove = async () => { throw new Error("Docker unavailable"); };
    assert.equal((await request(`/sessions/${privateAsh.id}`, { method: "DELETE", cookie: ash.cookie })).status, 500);
    assert.ok(runtime.store.state.grants[privateAsh.id], "failed deletion keeps the session available for retry");
    sandbox.remove = realRemove;
    const hostClosed = once(host.ws, "close"); await request("/logout", { method: "POST", cookie: ash.cookie }); await hostClosed;
    assert.equal((await request("/me", { cookie: ash.cookie })).status, 401);
    const reloaded = new MultiplayerStore(directory);
    assert.equal(reloaded.authenticate(mahit.cookie.split("=")[1]).preferences.fontSize, 19, "login and preferences survive restart");
    const disk = await readFile(join(directory, "accounts.json"), "utf8");
    assert.ok(!disk.includes("a long test password!")); assert.ok(!disk.includes(invitation.token)); assert.ok(!disk.includes(mahit.cookie.split("=")[1]));
    assert.equal((await fetch(base + "/api/files/read?path=/etc/passwd", { headers: { Cookie: mahit.cookie } })).status, 404);
  } finally { for (const ws of sockets) ws.terminate(); await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});
test("proxy blocks host, private networks and unapproved destinations", () => {
  for (const address of ["0.0.0.0", "10.0.0.2", "127.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.3", "::1", "::ffff:127.0.0.1", "224.0.0.1"]) assert.equal(proxy.publicIPv4(address), false, address);
  assert.equal(proxy.publicIPv4("8.8.8.8"), true);
  for (const host of ["localhost:443", "host.docker.internal:443", "api.anthropic.com.evil.test:443", "api.anthropic.com:80", "api.anthropic.com@localhost:443", "github.com:443/path"]) assert.equal(proxy.target(host), null);
  assert.equal(proxy.target("api.anthropic.com:443"), "api.anthropic.com");
});
