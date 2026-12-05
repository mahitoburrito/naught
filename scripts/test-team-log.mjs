// The team log: every signed-in member reads everyone's decisions and notes,
// with the author's name. Chats are not in it. Real account service, no agents.
// Run: npm run build:electron && node --test scripts/test-team-log.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMultiplayer } from "../dist/electron/server/multiplayer.js";

class Sandbox { async health() { return { ready: true }; } async create() {} async attach() {} replay() { return ""; } close() {} input() {} resize() {} async remove() {} async pause() {} }

test("decisions are shared with the team, by name, and nothing else is", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pane-team-log-"));
  const runtime = await startMultiplayer({ port: 0, directory, sandbox: new Sandbox() });
  const base = `http://localhost:${runtime.port}`;
  const request = (path, { method = "GET", body, cookie, bearer } = {}) => fetch(base + "/api/multiplayer" + path, { method, headers: { Origin: base, ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const register = async (token, name, path = "/accept") => {
    const response = await request(path, { method: "POST", body: { token, name, username: name.toLowerCase(), password: "a long test password!" } });
    assert.equal(response.status, 200, await response.clone().text());
    return { cookie: response.headers.get("set-cookie").split(";")[0], ...(await response.json()) };
  };
  const log = async (actor, query = "") => (await (await request(`/log${query}`, { cookie: actor.cookie })).json()).entries;
  const entry = (id, text, extra = {}) => ({ id, kind: "decision", text, chat: "Design the server mode", agentId: "claude", project: "/Users/someone/code/pane", at: Date.now() - 1000, ...extra });
  try {
    const setup = await readFile(join(directory, "setup-key"), "utf8");
    const ash = await register(setup, "Ash", "/setup");
    const invite = await (await request("/invites", { method: "POST", cookie: ash.cookie, body: { name: "Mahit" } })).json();
    const mahit = await register(invite.token, "Mahit");

    // Nobody outside the team reads or writes it.
    assert.equal((await request("/log")).status, 401);
    assert.equal((await request("/log", { method: "POST", body: { entries: [entry("11111111-aaaa", "From nowhere")] } })).status, 401);

    // Mahit writes a decision down. Ash sees it, with Mahit's name.
    const mahitId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    assert.deepEqual(await (await request("/log", { method: "POST", cookie: mahit.cookie, body: { entries: [entry(mahitId, "Use Postgres, because the data is relational.")] } })).json(), { added: 1 });
    const seen = await log(ash);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].author.name, "Mahit");
    assert.equal(seen[0].text, "Use Postgres, because the data is relational.");
    assert.equal(seen[0].project, "pane", "only the folder's name leaves the author's computer");
    assert.equal(JSON.stringify(seen).includes("/Users/someone"), false);

    // Sending it again adds nothing, and nobody can write over someone else's entry.
    assert.deepEqual(await (await request("/log", { method: "POST", cookie: mahit.cookie, body: { entries: [entry(mahitId, "Use Postgres, because the data is relational.")] } })).json(), { added: 0 });
    assert.deepEqual(await (await request("/log", { method: "POST", cookie: ash.cookie, body: { entries: [entry(mahitId, "Use MySQL instead."), entry("7c9e6679-7425-40de-944b-e07fc1f90ae7", "Reach the server through an SSH tunnel.", { kind: "note" }), { id: "bad id!", kind: "decision", text: "x" }, entry("22222222-bbbb", "   "), entry("33333333-cccc", "Wrong kind", { kind: "secret" })] } })).json(), { added: 1 });
    const both = await log(mahit);
    assert.deepEqual(both.map(item => [item.author.name, item.kind, item.text]).sort(), [["Ash", "note", "Reach the server through an SSH tunnel."], ["Mahit", "decision", "Use Postgres, because the data is relational."]]);

    // Search needs every word.
    assert.deepEqual((await log(ash, "?q=postgres%20relational")).map(item => item.author.name), ["Mahit"]);
    assert.deepEqual(await log(ash, "?q=postgres%20giraffe"), []);

    // An agent's key can always read the log (reading is always on), and writes only with sharing switched on.
    const key = async scopes => (await (await request("/automation", { method: "POST", cookie: ash.cookie, body: { scopes } })).json()).token;
    const reader = await key(["create"]);
    assert.equal((await request("/log", { bearer: reader })).status, 200);
    assert.equal((await request("/log", { method: "POST", bearer: reader, body: { entries: [entry("44444444-dddd", "Agent note")] } })).status, 403);
    const sharer = await key(["share"]);
    assert.equal((await request("/log", { bearer: reader })).status, 401, "a replaced key stops working");
    assert.deepEqual(await (await request("/log", { method: "POST", bearer: sharer, body: { entries: [entry("44444444-dddd", "Agent note", { kind: "note" })] } })).json(), { added: 1 });
    assert.equal((await request("/log/44444444-dddd", { method: "DELETE", cookie: ash.cookie })).status, 200);

    // The author can take an entry back; another member cannot; the host can.
    assert.equal((await request(`/log/${mahitId}`, { method: "DELETE", cookie: mahit.cookie })).status, 200);
    assert.equal((await request("/log/7c9e6679-7425-40de-944b-e07fc1f90ae7", { method: "DELETE", cookie: mahit.cookie })).status, 403);
    assert.equal((await request("/log/no-such-entry", { method: "DELETE", cookie: ash.cookie })).status, 404);
    assert.deepEqual((await log(ash)).map(item => item.author.name), ["Ash"]);

    // A member who leaves keeps their entries on the log, without access.
    await request("/log", { method: "POST", cookie: mahit.cookie, body: { entries: [entry("55555555-eeee", "Keep staging data for a week.")] } });
    await request(`/members/${mahit.user.id}`, { method: "DELETE", cookie: ash.cookie });
    assert.equal((await request("/log", { cookie: mahit.cookie })).status, 401);
    assert.equal((await log(ash)).some(item => item.text === "Keep staging data for a week."), true);
  } finally { await runtime.close?.(); await rm(directory, { recursive: true, force: true }); }
});
