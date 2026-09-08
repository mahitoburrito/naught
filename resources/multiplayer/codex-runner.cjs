'use strict';
// One fixed native thread per isolated container. This socket is never exposed
// to the host network. The desktop adapter owns authorization and generations.
const fs = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');
const permissions = require('./codex-permissions.cjs');
const { readGoal } = require('./codex-goal.cjs');
const { SessionTools } = require('./session-tools.cjs');
const SOCKET = '/tmp/openui-codex-runner.sock';
const LOCK = '/tmp/openui-codex-runner.lock';
const CONFIG = '/home/node/.openui-codex-runner.json';
const MAX = 8 * 1024 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function connect(request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(SOCKET); let buffer = '';
    socket.setTimeout(25000, () => socket.destroy(new Error('Runner reply timed out')));
    socket.on('connect', () => socket.end(JSON.stringify(request) + '\n'));
    socket.on('data', part => { buffer += part; if (Buffer.byteLength(buffer) > MAX) socket.destroy(new Error('Runner reply too large')); });
    socket.on('error', reject);
    socket.on('end', () => { try { resolve(JSON.parse(buffer)); } catch { reject(new Error('Incomplete runner reply')); } });
  });
}
async function serve() {
  // Never remove a stale lock automatically: another process may still work.
  // Restarting the whole container clears /tmp only after all old compute ends.
  try { fs.mkdirSync(LOCK, { mode: 448 }); } catch (error) { if (error.code === 'EEXIST') return; throw error; }
  const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const sessionTools = new SessionTools(config);
  if (!UUID.test(config.nativeId) || !Number.isSafeInteger(config.generation) || config.generation < 1 || !/^\/home\/node\/\.codex\/sessions\/rollout-[a-zA-Z0-9T:._/-]+\.jsonl$/.test(config.path) || config.path.split('/').includes('..') || !/^\/workspace(?:\/[^\x00-\x1f]*)?$/.test(config.cwd) || config.cwd.split('/').includes('..')) throw new Error('Invalid native runner binding');
  const cwd = fs.realpathSync(config.cwd);
  if (cwd !== '/workspace' && !cwd.startsWith('/workspace/')) throw new Error('The project must stay inside this runner');
  const pending = new Map(), completed = new Set(); let sequence = 0, buffer = '', dead = false, activeTurn = null, version = 0, initialized = false, lastError = '', submitting = 0;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(process.env.OPENUI_PROXY_IP || '')) throw new Error('Runner proxy is missing');
  const proxy = `http://${process.env.OPENUI_PROXY_IP}:8080`;
  const toolArgs = config.sessionId ? ['-c', 'mcp_servers.openui_session={command="node",args=["/opt/openui/session-mcp.cjs"],required=true,tool_timeout_sec=110,enabled_tools=["openui_context","openui_send_session","openui_share","openui_keep_local","openui_local_items"],tools={openui_context={approval_mode="approve"},openui_send_session={approval_mode="approve"},openui_share={approval_mode="approve"},openui_keep_local={approval_mode="approve"},openui_local_items={approval_mode="approve"}}}'] : [];
  const child = spawn('codex', ['app-server', ...permissions.args(), ...toolArgs, '--listen', 'stdio://'], { cwd, env: { ...process.env, HOME: '/home/node', CODEX_HOME: '/home/node/.codex', HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: 'localhost,127.0.0.1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const fail = message => { dead = true; lastError ||= message; for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)); } pending.clear(); };
  child.on('error', () => fail('Codex could not start'));
  child.on('exit', () => fail('Codex stopped; reconnect the runner'));
  child.stdin.on('error', () => fail('Codex connection ended'));
  const send = message => { if (dead) throw new Error(lastError); child.stdin.write(JSON.stringify(message) + '\n'); };
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    if (dead) return reject(new Error(lastError));
    if (pending.size >= 32) return reject(new Error('Codex is busy'));
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Codex did not confirm ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer });
    try { send({ id, method, params }); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  child.stdout.on('data', part => {
    buffer += part;
    if (Buffer.byteLength(buffer) > MAX) { fail('Codex returned too much data'); child.kill('SIGTERM'); return; }
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event.method && event.id !== undefined) {
        // No arbitrary server requests or approval grants cross this adapter.
        send({ id: event.id, error: { code: -32601, message: 'This shared runner does not expose that client action' } });
        continue;
      }
      const request = pending.get(event.id);
      if (request) { clearTimeout(request.timer); pending.delete(event.id); event.error ? request.reject(new Error(event.error.message || 'Codex refused the action')) : request.resolve(event.result); continue; }
      if (event.params?.threadId !== config.nativeId) continue;
      version++;
      if (event.method === 'turn/started') activeTurn = event.params.turn.id;
      if (event.method === 'turn/completed') { completed.add(event.params.turn.id); if (completed.size > 1024) completed.delete(completed.values().next().value); if (event.params.turn.id === activeTurn) activeTurn = null; }
    }
  });
  const ready = (async () => {
    await rpc('initialize', { clientInfo: { name: 'openui_isolated_runner', version: '1' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    if (!config.provider || config.provider.requiresOpenaiAuth !== false) {
      const account = await rpc('account/read', { refreshToken: false });
      if (!account.account) throw new Error('Sign into Codex on the receiving computer first');
    }
    const provider = config.provider ? { modelProvider: config.provider.id, config: { [`model_providers.${config.provider.id}`]: config.provider.settings } } : { modelProvider: 'openai' };
    const mcp = config.sessionId ? { 'mcp_servers.openui_session': { command: 'node', args: ['/opt/openui/session-mcp.cjs'], required: true, tool_timeout_sec: 110, enabled_tools: ['openui_context', 'openui_send_session', 'openui_share', 'openui_keep_local', 'openui_local_items'], tools: { openui_context: { approval_mode: 'approve' }, openui_send_session: { approval_mode: 'approve' }, openui_share: { approval_mode: 'approve' }, openui_keep_local: { approval_mode: 'approve' }, openui_local_items: { approval_mode: 'approve' } } } } : {};
    const resumed = await permissions.resume(rpc, { ...provider, config: { ...provider.config, ...permissions.config(), ...mcp }, ...(config.model ? { model: config.model } : {}), threadId: config.nativeId, path: config.path, cwd, runtimeWorkspaceRoots: [cwd], permissions: permissions.PROFILE, approvalPolicy: 'never', excludeTurns: true });
    if (resumed.thread.id !== config.nativeId || resumed.cwd !== cwd || resumed.modelProvider !== (config.provider?.id || 'openai')) throw new Error('Codex resumed a different native session or provider');
    if (resumed.activePermissionProfile?.id !== permissions.PROFILE || resumed.approvalPolicy !== 'never') throw new Error('Codex did not enforce the shared-session permission profile');
    const loaded = await rpc('thread/loaded/list');
    if (loaded.data.length !== 1 || loaded.data[0] !== config.nativeId) throw new Error('This runner must own exactly one native thread');
    if (config.sessionId) {
      const inventory = await rpc('mcpServerStatus/list', { threadId: config.nativeId, limit: 100 });
      const server = inventory.data.find(item => item.name === 'openui_session');
      if (!server?.tools?.openui_context || !server.tools.openui_send_session || !server.tools.openui_share || !server.tools.openui_keep_local || !server.tools.openui_local_items) throw new Error('OpenUI session tools did not load: ' + JSON.stringify(inventory.data.map(item => ({ name: item.name, tools: Object.keys(item.tools || {}), state: item.runtimeStatus }))));
    }
    initialized = true;
  })().catch(error => { lastError = error.message; child.kill('SIGTERM'); throw error; });
  void ready.catch(() => {});
  let tail = Promise.resolve(); const requests = new Map();
  async function action(input) {
    if (!input || input.nativeId !== config.nativeId || input.generation !== config.generation) throw new Error('This request belongs to an old or different runner');
    if (input.action === 'status') return { state: dead ? 'stopped' : initialized ? 'active' : 'starting', nativeId: config.nativeId, generation: config.generation, modelProvider: config.provider?.id || 'openai', permissions: initialized ? permissions.PROFILE : undefined, working: !!activeTurn, version, pid: process.pid, error: dead ? lastError : undefined };
    await ready;
    if (dead) throw new Error(lastError);
    if (input.action === 'openui-tool') {
      if (input.name !== 'openui_context' && !activeTurn) throw new Error('Sharing needs a current owner prompt');
      return sessionTools.call(input.name, input.args);
    }
    if (input.action === 'tool-claim') return sessionTools.claim();
    if (input.action === 'tool-finish') { sessionTools.finish(input.id, input.reply); return null; }
    if (input.action === 'transcript') {
      const stat = fs.lstatSync(config.path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Native history is unavailable');
      const length = Math.min(stat.size, 2 * 1024 * 1024), offset = stat.size - length, fd = fs.openSync(config.path, 'r'), bytes = Buffer.alloc(length);
      try { fs.readSync(fd, bytes, 0, length, offset); } finally { fs.closeSync(fd); }
      let raw = bytes.toString('utf8'); if (offset) raw = raw.slice(raw.indexOf('\n') + 1);
      raw = raw.slice(0, raw.lastIndexOf('\n') + 1);
      return { raw, working: !!activeTurn, nativeId: config.nativeId, goalSnapshot: readGoal('/home/node/.codex', config.nativeId) };
    }
    if (input.action === 'idle') {
      if (activeTurn || submitting) throw new Error('Let the current turn finish before moving');
      return { idle: true };
    }
    if (input.action !== 'prompt' || !UUID.test(input.requestId) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 12000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input.text) || !Array.isArray(input.attachments) || input.attachments.length > 8) throw new Error('Invalid shared prompt');
    const images = input.attachments.map(id => {
      if (!/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(id)) throw new Error('Invalid image');
      const path = `/workspace/.openui-images/${id}`, stat = fs.lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 20 * 1024 * 1024 || fs.realpathSync(path) !== path) throw new Error('Image is outside this session');
      return { type: 'localImage', path };
    });
    if (input.actorId !== undefined && !UUID.test(input.actorId)) throw new Error('Invalid prompt sender');
    const fingerprint = JSON.stringify([input.text, input.attachments, input.actorId]);
    const old = requests.get(input.requestId);
    if (old) { if (old.fingerprint !== fingerprint) throw new Error('Prompt ID already used'); return old.work; }
    if (requests.size >= 1024) throw new Error('This runner needs a clean checkpoint before accepting more prompts');
    submitting++;
    const work = tail.catch(() => {}).then(async () => {
      sessionTools.prompt(input.actorId, !!activeTurn);
      const text = images.length ? input.text + '\n\nAttached images (local files):\n' + images.map(image => image.path).join('\n') : input.text;
      const items = [{ type: 'text', text }, ...images];
      if (activeTurn) return rpc('turn/steer', { threadId: config.nativeId, expectedTurnId: activeTurn, input: items });
      const result = await rpc('turn/start', { threadId: config.nativeId, input: items });
      if (!completed.has(result.turn.id)) activeTurn = result.turn.id;
      return { turnId: result.turn.id };
    }).finally(() => { submitting--; });
    requests.set(input.requestId, { fingerprint, work }); tail = work;
    return work;
  }
  const server = net.createServer({ allowHalfOpen: true }, socket => {
    let input = ''; socket.setTimeout(25000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', part => { input += part; if (Buffer.byteLength(input) > 65536) socket.destroy(); });
    socket.on('end', () => {
      let value; try { value = JSON.parse(input); } catch { socket.end(JSON.stringify({ error: 'Invalid runner request' })); return; }
      if (value.action === 'openui-tool') socket.setTimeout(100000);
      void action(value).then(result => socket.end(JSON.stringify({ result })), error => socket.end(JSON.stringify({ error: error.message })));
    });
  });
  server.listen(SOCKET, () => fs.chmodSync(SOCKET, 384));
}

if (process.argv[2] === 'serve') serve().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
else if (process.argv[2] === 'request') {
  let input = ''; process.stdin.on('data', part => { input += part; if (Buffer.byteLength(input) > 65536) process.exit(1); });
  process.stdin.on('end', () => { let value; try { value = JSON.parse(input); } catch { process.exitCode = 1; return; } connect(value).then(reply => process.stdout.write(JSON.stringify(reply)), error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; }); });
} else { process.stderr.write('Choose serve or request\n'); process.exitCode = 1; }
