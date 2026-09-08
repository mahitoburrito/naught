'use strict';
// Fixed image code. No host account key or general network/file proxy lives here.
const fs = require('node:fs'), net = require('node:net');
const { createInterface } = require('node:readline');
const { tools, instructions, validate } = require('./session-tools.cjs');
const config = JSON.parse(fs.readFileSync('/home/node/.openui-codex-runner.json', 'utf8'));
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
function call(name, args) {
  validate(name, args);
  return new Promise((resolve, reject) => {
    const socket = net.connect('/tmp/openui-codex-runner.sock'); let buffer = '';
    socket.setTimeout(100000, () => socket.destroy(new Error('OpenUI tool connection timed out')));
    socket.on('connect', () => socket.end(JSON.stringify({ action: 'openui-tool', nativeId: config.nativeId, generation: config.generation, name, args })));
    socket.on('data', part => { buffer += part; if (Buffer.byteLength(buffer) > 16384) socket.destroy(new Error('OpenUI tool reply too large')); });
    socket.on('error', reject);
    socket.on('end', () => { try { const value = JSON.parse(buffer); value.error ? reject(new Error(value.error)) : resolve(value.result); } catch { reject(new Error('Incomplete OpenUI tool reply')); } });
  });
}
let pending = 0;
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
  let request;
  try {
    if (line.length > 4096) throw new Error('OpenUI tool request too large');
    request = JSON.parse(line); if (request.id === undefined) return;
    if (request.method === 'initialize') return reply(request.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'openui-session', version: '1.0.0' }, instructions });
    if (request.method === 'ping') return reply(request.id, {});
    if (request.method === 'tools/list') return reply(request.id, { tools });
    if (request.method !== 'tools/call' || pending >= 8) throw new Error('OpenUI tool unavailable');
    pending++;
    try { reply(request.id, { content: [{ type: 'text', text: JSON.stringify(await call(request.params?.name, request.params?.arguments || {})) }] }); }
    finally { pending--; }
  } catch (error) { if (request?.id !== undefined) reply(request.id, { isError: true, content: [{ type: 'text', text: error.message }] }); }
});
