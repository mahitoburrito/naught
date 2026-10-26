import test from 'node:test';
import assert from 'node:assert/strict';
import { commandView, commandInput } from '../dist/electron/server/services/agentCommandView.js';
const session = { agentId: 'codex', pty: {}, codexSessionId: 'test', createdAt: '2020-01-01' };
const catalogue = 'GPT-6-Astra\n› /\n  /model      Choose a model\n  /mcp        Manage tools\n  /plugin:hello-world      A custom skill\n↑ ↓ select · enter confirm · esc back';
test('mirrors native catalogue including custom commands', () => {
 const view = commandView(session, catalogue, '/');
 assert.equal(view.browsing, true);
 assert.deepEqual(view.commands.map(c => c.name), ['/model', '/mcp', '/plugin:hello-world']);
 assert.deepEqual(commandInput(view, { action: 'command', text: '/plugin:hello-world test' }), ['\x15', '\x1b[200~/plugin:hello-world test\x1b[201~', '\r']);
 assert.throws(() => commandInput(view, { action: 'command', text: '/model\nYes' }));
});
test('settings retain warnings and cannot be selected with a blind Enter', () => {
 const view = commandView(session, 'Advanced Reasoning\n⚠ Consumes usage limits faster\n› 1. Max  More quality\n  2. Ultra  Highest usage\nenter select · esc back');
 assert.equal(view.control.menu.kind, 'effort');
 assert.match(view.control.menu.detail, /Consumes usage/);
 assert.throws(() => commandInput(view, { action: 'key', key: 'enter' }));
});
test('unknown approvals retain the whole visible question and need an explicit action', () => {
 const screen = 'Would you like to run this command?\nrm /path/to/file\nThis will delete a file.\n› 1. Yes\n  2. No\nenter select · esc back';
 const view = commandView(session, screen);
 assert.equal(view.text, screen);
 assert.equal(view.browsing, false); assert.equal(view.navigation, true);
 assert.equal(view.options[1].label, 'No'); assert.match(view.question, /This will delete a file/);
 assert.equal(view.canReply, false);
 assert.deepEqual(commandInput(view, { action: 'key', key: 'down' }), ['\x1b[B']);
 assert.throws(() => commandInput(view, { action: 'command', text: '/model' }));
});
test('finished commands show the result without terminal frame or idle prompt', () => {
 const view = commandView(session, 'Old output\n› /status\n╭─────────────╮\n│ Model: GPT-6 │\n│ Usage: 12%   │\n╰─────────────╯\n› Ask Codex to do anything\n? for shortcuts', '/status');
 assert.equal(view.text, 'Model: GPT-6\nUsage: 12%');
 assert.equal(view.canReply, false); assert.equal(view.canBack, false);
 for (const body of [{ action: 'key', key: 'enter' }, { action: 'reply', text: 'Yes' }, { action: 'command', text: '/model' }]) assert.throws(() => commandInput(view, body));
});
test('reply input rejects control-key injection and screen version covers the whole warning', () => {
 const view = commandView(session, 'Sign in to continue\nEnter your code:');
 assert.equal(view.canReply, true);
 assert.deepEqual(commandInput(view, { action: 'reply', text: 'test-code' }), ['\x1b[200~test-code\x1b[201~', '\r']);
 assert.throws(() => commandInput(view, { action: 'reply', text: 'code\x1b[A' }));
 assert.notEqual(view.version, commandView(session, 'Sign in to continue\nEnter your password:').version);
});

test('native search does not run commands, and a restarted agent invalidates old choices', () => {
 const view = commandView(session, catalogue, '/');
 assert.deepEqual(commandInput(view, { action: 'search', text: '/stat' }), ['\x15', '\x1b[200~/stat\x1b[201~']);
 assert.throws(() => commandInput(view, { action: 'search', text: '/stat\r' }));
 assert.notEqual(view.version, commandView({ ...session, pty: { pid: 99 } }, catalogue, '/').version);
});
