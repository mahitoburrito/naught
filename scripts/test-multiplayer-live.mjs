// Opt-in live test: uses the normal installed Codex login and real model replies.
// Run: npm run build:electron && node scripts/test-multiplayer-live.mjs
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, realpath } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

const exec = promisify(execFile);
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
const started = Date.now(), phases = [], sockets = [], nativeIds = [];
const directory = await mkdtemp(join(tmpdir(), 'openui-live-multiplayer-'));
const workspace = join(directory, 'workspace'), accounts = join(directory, 'accounts');
await mkdir(workspace);
const canonicalWorkspace = await realpath(workspace);
await writeFile(join(workspace, 'AGENTS.md'), 'This is a disposable OpenUI chat transport test. Follow the supplied text-only test prompts. Do not use tools, access files, or contact other people.\n');
const password = 'Disposable OpenUI live test';
const manifestPath = process.env.OPENUI_LIVE_UI_MANIFEST;
let interrupted = false;
const mark = (phase, detail = '') => { phases.push({ phase, detail, seconds: Math.round((Date.now() - started) / 1000) }); console.log(`PASS ${phase}${detail ? `: ${detail}` : ''}`); };
async function until(fn, label, timeout = 180000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (interrupted) throw new Error('Live test interrupted'); const value = await fn(); if (value) return value; await delay(500); }
  throw new Error(`Timed out: ${label}`);
}
async function freePort() {
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port; await new Promise(done => listener.close(done)); return port;
}
const localPort = await freePort();
const localBase = `http://localhost:${localPort}`;
const unusedSandbox = { async create() { throw new Error('Sharing must not create a second agent'); }, async remove() { throw new Error('Sharing must not delete the native agent'); }, async health() { return { ready: true }; }, close() {} };
let gateway, child, hostChat, codexId, outcome = 'failed', failure;
let serverLogs = '', terminal = '', lastHistory;
const signalExit = () => { interrupted = true; child?.kill('SIGINT'); };
process.once('SIGINT', signalExit); process.once('SIGTERM', signalExit);
async function local(path, method = 'GET', body) {
  const response = await fetch(localBase + '/api' + path, { method, headers: { Origin: localBase, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  return { status: response.status, data: await response.json() };
}
async function api(identity, path, method = 'GET', body) {
  const origin = `http://localhost:${gateway.port}`;
  const response = await fetch(origin + '/api/multiplayer' + path, { method, headers: { Origin: origin, ...(identity?.cookie ? { Cookie: identity.cookie } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
async function connect(identity, id, localSocket = false, raw = false) {
  const origin = localSocket ? localBase : `http://localhost:${gateway.port}`;
  const ws = new WebSocket(origin.replace('http', 'ws') + `/ws?sessionId=${id}${localSocket || raw ? '' : '&chat=1'}`, { headers: { Origin: origin, ...(identity?.cookie ? { Cookie: identity.cookie } : {}) } });
  sockets.push(ws); const messages = [];
  ws.on('message', bytes => { const value = JSON.parse(bytes); messages.push(value); if (localSocket && value.type === 'output') terminal = (terminal + value.data).slice(-64000); });
  ws.on('error', () => {}); await once(ws, 'open'); return { ws, messages };
}
async function send(chat, text, requestId) {
  chat.ws.send(JSON.stringify({ type: 'chat-input', data: text, requestId }));
  const ack = await until(() => chat.messages.find(value => value.requestId === requestId && ['chat-input-accepted', 'chat-input-error'].includes(value.type)), `prompt acknowledgment ${requestId}`, 20000);
  assert.equal(ack.type, 'chat-input-accepted', ack.message);
}
async function reply(marker) {
  return until(async () => {
    const result = await local(`/sessions/${nativeIds[0]}/messages`);
    lastHistory = result.data; codexId ||= result.data.codexSessionId;
    return result.data.messages?.some(message => message.role === 'assistant' && message.text?.includes(marker)) ? result.data : false;
  }, `real assistant reply ${marker}`);
}
try {
  const login = await exec('codex', ['login', 'status'], { timeout: 10000 });
  assert.match(login.stdout + login.stderr, /Logged in/); mark('Installed Codex login available', (await exec('codex', ['--version'])).stdout.trim());
  gateway = await startMultiplayer({ port: 0, directory: accounts, localPort, sandbox: unusedSandbox });
  child = spawn(process.execPath, ['dist/electron/server/index.js'], { cwd: resolve(import.meta.dirname, '..'), env: { ...process.env, PORT: String(localPort), OPENUI_DATA_DIR: join(directory, 'local'), OPENUI_CONTROL_DIR: join(directory, 'control'), OPENUI_MULTIPLAYER_DIR: accounts, OPENUI_MULTIPLAYER_PORT: String(gateway.port), LAUNCH_CWD: workspace, OPENUI_QUIET: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', value => { serverLogs = (serverLogs + value).slice(-12000); }); child.stderr.on('data', value => { serverLogs = (serverLogs + value).slice(-12000); });
  await until(async () => { try { return (await local('/config')).status === 200; } catch { return false; } }, 'local server', 20000);
  const setup = await api(null, '/setup', 'POST', { token: await readFile(gateway.store.setupFile, 'utf8'), username: 'ash', name: 'Ash test', password });
  assert.equal(setup.status, 200); const ash = { cookie: setup.cookie, user: setup.data.user };
  async function member(name) {
    const invited = await api(ash, '/invites', 'POST', { name }); assert.equal(invited.status, 201);
    const accepted = await api(null, '/accept', 'POST', { token: invited.data.token, username: name.toLowerCase(), name, password }); assert.equal(accepted.status, 200);
    return { cookie: accepted.cookie, user: accepted.data.user };
  }
  const mahit = await member('Mahit'), outsider = await member('Outsider');
  mark('Owner setup and two invite signups');
  const codexPath = (await exec('/usr/bin/which', ['codex'])).stdout.trim();
  const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;
  // Trust only this newly authored fixture. Some CLI versions still persist
  // this choice; cleanup removes only this fixture's simple trust entry.
  const trust = `projects.${JSON.stringify(canonicalWorkspace)}.trust_level="trusted"`;
  const created = await local('/sessions', 'POST', { agentId: 'codex', agentName: 'Codex', command: `${quote(codexPath)} --no-alt-screen --sandbox read-only --ask-for-approval never --config ${quote(trust)}`, cwd: workspace, nodeId: 'live-native', customName: 'Live shared chat' });
  assert.equal(created.status, 200, JSON.stringify(created.data)); nativeIds.push(created.data.sessionId);
  hostChat = await connect(null, nativeIds[0], true);
  const privateSession = await local('/sessions', 'POST', { agentId: 'shell', agentName: 'Private test shell', command: '', cwd: workspace, nodeId: 'live-private', customName: 'Unshared notes' });
  assert.equal(privateSession.status, 200); nativeIds.push(privateSession.data.sessionId);
  // Native startup consent is answered only through the host's own terminal.
  let approved = false;
  await until(async () => {
    const result = await local(`/sessions/${nativeIds[0]}/messages`); lastHistory = result.data;
    if (result.data.startupPrompt && !approved) { hostChat.ws.send(JSON.stringify({ type: 'input', data: '\r' })); approved = true; await delay(1500); return false; }
    const visible = terminal.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
    if (!approved && /Do\s*you\s*trust\s*the\s*contents\s*of\s*this\s*directory/i.test(visible)) { hostChat.ws.send(JSON.stringify({ type: 'input', data: '\r' })); approved = true; await delay(1500); return false; }
    return result.data.state === 'ready' && !result.data.startupPrompt && /OpenAI\s*Codex/i.test(visible);
  }, 'native Codex startup', 120000);
  await send(hostChat, 'This is a disposable chat test. Do not use tools. Reply with exactly OPENUI_ASH_READY.', 'host-first');
  await reply('OPENUI_ASH_READY'); mark('Real native Codex replied to the host');
  assert.deepEqual((await api(mahit, '/sessions')).data, []); assert.deepEqual((await api(outsider, '/sessions')).data, []);
  const shared = await api(ash, `/local-sessions/${nativeIds[0]}/share`, 'POST', { userId: mahit.user.id, message: 'Please join this same chat.' });
  assert.equal(shared.status, 201); assert.equal(shared.data.mode, 'same-session'); const sharedId = shared.data.id;
  assert.equal(gateway.store.state.grants[sharedId].localSessionId, nativeIds[0]);
  const visibleSessions = (await api(mahit, '/sessions')).data;
  assert.equal(visibleSessions.length, 1); assert.equal(visibleSessions[0].sourceSessionId, undefined);
  const inbox = (await api(mahit, '/notifications')).data; assert.equal(inbox.length, 1); assert.equal(inbox[0].sessionId, sharedId);
  assert.equal((await api(outsider, `/sessions/${sharedId}/messages`)).status, 404);
  assert.equal((await api(mahit, `/sessions/${nativeIds[1]}/messages`)).status, 404);
  assert.equal((await api(mahit, `/sessions/${sharedId}/files`)).status, 404);
  assert.equal((await api(mahit, `/sessions/${sharedId}/input`, 'POST', { text: 'not allowed' })).status, 404);
  await assert.rejects(connect(mahit, sharedId, false, true), /403/);
  mark('One shared chat, inbox alert, private sessions and raw terminal blocked');
  let mahitChat = await connect(mahit, sharedId);
  await send(mahitChat, 'Do not use tools. Reply with exactly OPENUI_MAHIT_JOINED.', 'mahit-first');
  await reply('OPENUI_MAHIT_JOINED'); mark('Mahit prompted the same real Codex agent');
  const ashChat = await connect(ash, sharedId);
  await send(ashChat, 'Do not use tools. Reply with exactly OPENUI_ASH_FOLLOWUP.', 'ash-shared');
  const transcript = await reply('OPENUI_ASH_FOLLOWUP');
  const ownerHistory = (await api(ash, `/sessions/${sharedId}/messages`)).data;
  const recipientHistory = (await api(mahit, `/sessions/${sharedId}/messages`)).data;
  assert.deepEqual(ownerHistory.messages, recipientHistory.messages);
  for (const marker of ['OPENUI_ASH_READY', 'OPENUI_MAHIT_JOINED', 'OPENUI_ASH_FOLLOWUP']) assert.ok(recipientHistory.messages.some(message => message.role === 'assistant' && message.text?.includes(marker)), marker);
  assert.equal(transcript.codexSessionId, codexId); assert.equal((await local('/sessions')).data.length, 2);
  assert.ok(!mahitChat.messages.some(message => message.type === 'output'));
  mark('Both identities see all three real replies in one unchanged Codex session');
  await gateway.close(); gateway = await startMultiplayer({ port: 0, directory: accounts, localPort, sandbox: unusedSandbox });
  const newLogin = await api(null, '/login', 'POST', { username: 'mahit', password }); assert.equal(newLogin.status, 200); mahit.cookie = newLogin.cookie;
  assert.equal((await api(mahit, '/notifications')).data[0].id, inbox[0].id);
  assert.deepEqual((await api(mahit, `/sessions/${sharedId}/messages`)).data.messages, recipientHistory.messages);
  mark('Gateway restart and fresh login keep the inbox and same history');
  if (manifestPath) {
    const doneFile = join(directory, 'ui-done');
    await writeFile(manifestPath, JSON.stringify({ url: `http://localhost:${gateway.port}/multiplayer`, username: 'mahit', password, sharedId, nativeId: nativeIds[0], localBase, doneFile }, null, 2), { mode: 0o600 });
    console.log(`UI fixture ready: ${manifestPath}`);
    await until(async () => { try { await access(doneFile); return true; } catch { return false; } }, 'independent recipient UI test', 20 * 60 * 1000);
    mark('Independent recipient UI run finished');
  }
  mahitChat = await connect(mahit, sharedId); const revoked = once(mahitChat.ws, 'close');
  assert.equal((await api(ash, `/sessions/${sharedId}/shares/${mahit.user.id}`, 'DELETE')).status, 200);
  assert.equal((await revoked)[0], 1008);
  assert.equal((await api(mahit, `/sessions/${sharedId}/messages`)).status, 404);
  assert.equal((await api(mahit, `/sessions/${sharedId}/prompt`, 'POST', { text: 'Must be denied' })).status, 403);
  assert.deepEqual((await api(mahit, '/notifications')).data, []); assert.deepEqual((await api(mahit, '/sessions')).data, []);
  assert.ok((await local(`/sessions/${nativeIds[0]}/messages`)).data.messages.some(message => message.role === 'assistant' && message.text?.includes('OPENUI_MAHIT_JOINED')));
  mark('Revocation closes live socket, blocks prompts/history, preserves host chat'); outcome = 'passed';
} catch (error) {
  failure = error; console.error(`FAIL ${error.message}`);
  console.error('Last chat state:', JSON.stringify({ state: lastHistory?.state, startupPrompt: lastHistory?.startupPrompt, codexSessionId: lastHistory?.codexSessionId, messages: lastHistory?.messages?.length }));
  console.error('Test terminal tail:', terminal.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(-6000));
  console.error('Test server log tail:', serverLogs.slice(-3000));
} finally {
  for (const id of nativeIds) await local(`/sessions/${id}`, 'DELETE').catch(() => {});
  sockets.forEach(socket => socket.terminate());
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGINT'); await Promise.race([exited, delay(5000)]); if (child.exitCode === null) child.kill('SIGKILL'); }
  await gateway?.close();
  if (codexId) { try { await exec('codex', ['delete', '--force', codexId], { timeout: 20000 }); mark('Deleted only the disposable Codex transcript'); } catch { console.error(`Cleanup: disposable Codex transcript ${codexId} remains.`); } }
  const config = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
  try {
    const contents = await readFile(config, 'utf8');
    const header = `[projects.${JSON.stringify(canonicalWorkspace)}]`;
    const ownEntry = new RegExp(`${header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\ntrust_level = "trusted"\\r?\\n(?:\\r?\\n)?`, 'g');
    const next = contents.replace(ownEntry, '');
    if (next !== contents) await writeFile(config, next);
  } catch { console.error('Cleanup: check the disposable folder trust entry.'); }
  await rm(directory, { recursive: true, force: true });
  if (manifestPath) await rm(manifestPath, { force: true });
  process.removeListener('SIGINT', signalExit); process.removeListener('SIGTERM', signalExit);
  console.log(JSON.stringify({ outcome, elapsedSeconds: Math.round((Date.now() - started) / 1000), phases, error: failure?.message }));
}
if (failure) process.exitCode = 1;
