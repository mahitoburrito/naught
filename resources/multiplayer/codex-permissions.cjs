'use strict';
const fs = require('node:fs');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const PROFILE = 'openui_shared';
const SOCKET = '/tmp/openui-codex-runner.sock';
const PROBE = '/home/node/.openui-permissions-probe';
const denied = ['/home/node/.codex/auth.json', '/proc', SOCKET, '/tmp/openui-codex-runner.lock', '/home/node/.openui-codex-runner.json', PROBE];
const definition = () => ({ extends: ':workspace', filesystem: Object.fromEntries(denied.map(path => [path, 'deny'])) });
const config = () => ({ default_permissions: PROFILE, [`permissions.${PROFILE}`]: definition() });
const args = () => ['-c', `default_permissions="${PROFILE}"`, '-c', `permissions.${PROFILE}.extends=":workspace"`, '-c', `permissions.${PROFILE}.filesystem={${denied.map(path => `${JSON.stringify(path)}="deny"`).join(',')}}`];
const env = () => {
  fs.mkdirSync('/home/node/.codex', { recursive: true, mode: 448 });
  const stat = fs.lstatSync('/home/node/.codex');
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync('/home/node/.codex') !== '/home/node/.codex') throw new Error('Codex needs its own private home in this runner');
  return { ...process.env, HOME: '/home/node', CODEX_HOME: '/home/node/.codex' };
};

// Run a real native sandbox command before the old runner retires. Merely
// recognizing a profile name is not proof that this OS blocks credential reads.
async function check(cwd) {
  if (!/^\/workspace(?:\/[^\x00-\x1f]*)?$/.test(cwd) || cwd.split('/').includes('..') || fs.realpathSync(cwd) !== cwd || !fs.statSync(cwd).isDirectory()) throw new Error('Choose a project inside this runner');
  if (fs.existsSync(SOCKET) || fs.existsSync(PROBE)) throw new Error('Permission check requires an unused receiving runner');
  const proof = `/tmp/openui-permission-proof-${randomUUID()}.json`;
  fs.writeFileSync(PROBE, 'only a disposable sandbox check', { flag: 'wx', mode: 384 });
  const server = net.createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(SOCKET, resolve); });
    const script = `const fs=require('fs'),net=require('net');const paths=${JSON.stringify([PROBE, `/proc/${process.pid}/root${PROBE}`])};const result={blocked:paths.every(path=>{try{const fd=fs.openSync(path,'r');fs.closeSync(fd);return false}catch{return true}})};const socket=net.connect(${JSON.stringify(SOCKET)});const finish=blocked=>{result.socketBlocked=blocked;fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify(result));socket.destroy()};socket.once('connect',()=>finish(false));socket.once('error',()=>finish(true));socket.setTimeout(3000,()=>finish(false));`;
    const child = spawnSync('codex', ['sandbox', ...args(), '--permission-profile', PROFILE, '--include-managed-config', '-C', cwd, '--', 'node', '-e', script], { env: env(), encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
    if (child.status !== 0 || !fs.existsSync(proof)) throw new Error('This computer could not enforce the shared-session permissions');
    const result = JSON.parse(fs.readFileSync(proof, 'utf8'));
    if (result.blocked !== true || result.socketBlocked !== true) throw new Error('Shared agent commands could access a private credential or control path');
  } finally {
    await new Promise(resolve => server.close(() => resolve()));
    for (const path of [PROBE, proof]) { try { fs.unlinkSync(path); } catch {} }
  }
}
async function resume(rpc, params) {
  try { return await rpc('thread/resume', params); }
  catch (error) {
    // Codex can race while mounting a missing protected project directory for
    // its instruction reader. Retry only that explicit pre-turn failure, once,
    // after the SAME service proves it has no loaded thread. A timeout or a
    // missing reply is never evidence of absence. Do not loosen permissions.
    if (!/failed to load AGENTS\.md[\s\S]*bwrap: Can't remount readonly/.test(error.message || '')) throw error;
    const loaded = await rpc('thread/loaded/list');
    if (!Array.isArray(loaded?.data) || loaded.data.length !== 0) throw error;
    await new Promise(resolve => setTimeout(resolve, 100));
    return rpc('thread/resume', params);
  }
}
module.exports = { PROFILE, config, args, check, resume };
if (require.main === module) {
  if (process.argv[2] === 'check') check(process.argv[3]).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
  else if (process.argv[2] === 'run') {
    const child = spawn('codex', [...args(), ...process.argv.slice(3)], { stdio: 'inherit', env: env() });
    child.on('error', () => { process.exitCode = 1; }); child.on('exit', code => { process.exitCode = code ?? 1; });
  } else { process.stderr.write('Choose check or run\n'); process.exitCode = 1; }
}
