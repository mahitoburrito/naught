import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { startMultiplayer } from "../dist/electron/server/multiplayer.js";
import { MultiplayerStore } from "../dist/electron/server/services/multiplayerStore.js";

test("sending moves only the chosen session to Shared and persists a recipient-only inbox", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openui-send-test-"));
  const sandbox = { created: [], async create(...args) { this.created.push(args); }, async health() { return { ready: true }; }, async remove() {}, close() {} };
  const runtime = await startMultiplayer({ port: 0, directory, sandbox });
  const { store } = runtime;
  const base = `http://localhost:${runtime.port}`;
  const input = name => ({ username: name.toLowerCase(), name, password: "test account password" });
  const ash = await store.register({ ...input("Ash"), token: await readFile(store.setupFile, "utf8") }, true);
  const mahit = await store.register({ ...input("Mahit"), token: store.invite("Mahit").token }, false);
  const guest = await store.register({ ...input("Guest"), token: store.invite("Guest").token }, false);
  async function request(user, path, method = "GET", body) {
    const response = await fetch(`${base}/api/multiplayer${path}`, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${user.token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  const identity = join(directory, "agent-identity.json");
  const env = { ...process.env, OPENUI_MULTIPLAYER_IDENTITY: identity, OPENUI_SESSION_ID: "local-current-session" };
  delete env.OPENUI_MULTIPLAYER_SESSION_ID;
  async function tool(name, args = {}, context = env) {
    const result = await promisify(execFile)(process.execPath, ["bin/openui-control.js", "multiplayer", name, JSON.stringify(args)], { env: context });
    return JSON.parse(result.stdout).data;
  }
  async function enable(scopes) { const token = store.issueAutomation(ash.user, scopes); await writeFile(identity, JSON.stringify({ origin: base, token: token.token }), { mode: 0o600 }); }
  try {
    const own = (await request(ash, "/sessions", "POST", { name: "Fix login", agent: "codex" })).data;
    const untouched = (await request(ash, "/sessions", "POST", { name: "Secret notes", agent: "codex" })).data;
    const hidden = (await request(mahit, "/sessions", "POST", { name: "Mahit private", agent: "codex" })).data;
    assert.ok((await request(ash, "/sessions")).data.every(item => item.area === "private"));
    assert.deepEqual((await request(mahit, "/notifications")).data, []);
    await enable(["create"]);
    assert.equal((await tool("openui_context")).currentSessionId, "local-current-session");
    await assert.rejects(tool("openui_send_session", { sessionId: own.id, with: "mahit" }), /switched off/);
    await assert.rejects(tool("openui_send_session", { with: "mahit", name: "Handoff", message: "Only this note" }), /switched off/);
    await enable(["share"]);
    const sent = await tool("openui_send_session", { sessionId: own.id, with: "mahit", message: "Please review this" });
    assert.equal(sent.area, "shared"); assert.equal(sent.permission, "view");
    assert.equal((await request(mahit, "/sessions")).data.find(item => item.id === own.id).area, "shared");
    assert.equal((await request(ash, "/sessions")).data.find(item => item.id === untouched.id).area, "private");
    assert.ok(!(await request(ash, "/sessions")).data.some(item => item.id === hidden.id));
    assert.deepEqual((await request(guest, "/sessions")).data, []);
    const inbox = (await request(mahit, "/notifications")).data;
    assert.equal(inbox.length, 1); assert.equal(inbox[0].senderName, "Ash"); assert.equal(inbox[0].sessionName, "Fix login");
    assert.equal(inbox[0].message, "Please review this"); assert.equal(inbox[0].readAt, undefined);
    assert.deepEqual((await tool("openui_inbox")), [], "sender cannot read the recipient inbox");
    await tool("openui_send_session", { sessionId: own.id, with: "mahit", message: "Please review this" });
    assert.equal((await request(mahit, "/notifications")).data.length, 1, "retry does not add a second alert");
    assert.equal((await request(guest, `/notifications/${inbox[0].id}`, "PATCH")).status, 404);
    const reloaded = new MultiplayerStore(directory);
    assert.equal(reloaded.notifications(mahit.user).length, 1, "offline inbox survives restart");
    await request(mahit, `/notifications/${inbox[0].id}`, "PATCH");
    assert.ok((await request(mahit, "/notifications")).data[0].readAt);
    assert.equal((await request(mahit, `/sessions/${own.id}/send`, "POST", { userId: guest.user.id })).status, 404, "viewer cannot pass a session on");
    await request(ash, `/sessions/${own.id}/shares/${mahit.user.id}`, "DELETE");
    assert.deepEqual((await request(mahit, "/notifications")).data, []);
    assert.equal((await request(ash, "/sessions")).data.find(item => item.id === own.id).area, "private");
    await assert.rejects(tool("openui_send_session", { with: "mahit", name: "Handoff", message: "Only this note" }), /switched off/, "handoff also requires create scope");
    await enable(["share", "create"]);
    await assert.rejects(tool("openui_send_session", { with: "mahit" }), /short name and task note/);
    await assert.rejects(tool("openui_send_session", { sessionId: "some-other-local-session", with: "mahit", name: "No", message: "No" }), /Only the current local session/);
    await assert.rejects(tool("openui_send_session", { with: "mahit" }, { ...env, OPENUI_SESSION_ID: "" }), /No current OpenUI session/);
    ash.user.preferences.instructions = "Personal instructions must not be copied";
    const handoff = await tool("openui_send_session", { with: "mahit", name: "Login handoff", message: "The login button needs a loading state.", permission: "control" });
    assert.equal(handoff.mode, "handoff"); assert.equal(handoff.copied, "task note only");
    assert.equal(store.state.grants[handoff.id].sharedWith[mahit.user.id], "control");
    const created = sandbox.created.at(-1);
    assert.equal(created[1].instructions, ""); assert.equal(created[3], "The login button needs a loading state.");
    const countBeforeRetry = sandbox.created.length;
    const retried = await tool("openui_send_session", { with: "mahit", name: "Login handoff", message: "The login button needs a loading state.", permission: "control" });
    assert.equal(retried.id, handoff.id); assert.equal(sandbox.created.length, countBeforeRetry, "retry reuses the isolated handoff");
    assert.equal((await request(mahit, "/sessions")).data.find(item => item.id === handoff.id).handoff, created[3]);
    assert.ok(!(await request(guest, "/sessions")).data.some(item => item.id === handoff.id));
    await request(ash, `/sessions/${handoff.id}`, "DELETE");
    assert.deepEqual((await request(mahit, "/notifications")).data, []);
    const opened = await request(ash, "/sessions", "POST", { name: "For Mahit", agent: "codex", userId: mahit.user.id });
    assert.equal(opened.data.canAccess, false);
    const createdAlert = (await request(mahit, "/notifications")).data[0];
    assert.equal(createdAlert.kind, "created"); assert.equal(createdAlert.area, "private");
    assert.ok(!(await request(ash, "/sessions")).data.some(item => item.id === opened.data.id));
    const rpc = spawn(process.execPath, ["bin/openui-multiplayer-mcp.cjs"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; rpc.stdout.on("data", chunk => output += chunk);
    const exited = once(rpc, "exit");
    rpc.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n" + JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "openui_context" } }) + "\n");
    await exited;
    const messages = output.trim().split("\n").map(line => JSON.parse(line));
    assert.match(messages[0].result.instructions, /send this to Mahit/);
    assert.equal(JSON.parse(messages[1].result.content[0].text).currentSessionId, "local-current-session");
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});
