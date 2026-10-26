import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAgentMenu } from '../dist/electron/server/services/agentMenu.js';
const screen = `Select Model and Effort

  1. GPT-6.1-Sol             Latest model.
› 2. GPT-6-Astra (current)   Frontier model.
  3. GPT-6-Sol

enter select · esc back





`;
test('reads real model rows, descriptions, and cursor with blank terminal padding', () => {
 const menu = parseAgentMenu(screen);
 assert.equal(menu.kind, 'model'); assert.equal(menu.options.length, 3);
 assert.equal(menu.options[1].selected, true);
 assert.equal(menu.options[1].description, 'Frontier model.');
 assert.notEqual(parseAgentMenu(screen.replace('› 2.', '  2.').replace('  3.', '› 3.')).version, menu.version);
});
test('keeps effort footer out of descriptions and includes wrapped permission warnings', () => {
 const effort = parseAgentMenu('Select Reasoning Level for GPT-6-Astra\n› 1. Low (default)  Fast replies\n  2. High  More thought\nfor default · session · esc back');
 assert.equal(effort.kind, 'effort'); assert.equal(effort.options[1].description, 'More thought');
 const permissions = parseAgentMenu('Update Model Permissions\n› 1. Ask for approval (current)  Approval required\n  2. Full Access  Can edit files outside the workspace\n    and access the internet.\nenter select · esc back');
 assert.equal(permissions.kind, 'permissions');
 assert.match(permissions.options[1].description, /and access the internet/);
});
test('does not turn unknown menus or security confirmations into settings', () => {
 for (const value of ['Would you like to run this command?\n› 1. Yes\n  2. No\nenter select · esc back', 'Select Model and Effort\n› 1. A\n  2. B', screen + '\n› Ask Codex to do anything\n? for shortcuts', 'Do you trust this folder?\n› 1. Yes\n  2. No\nenter select · esc back']) assert.equal(parseAgentMenu(value), undefined, value);
});
test('only offers skipping the optional update', () => {
 const menu = parseAgentMenu('Update available · 1.0 → 2.0\n› 1. Update now\n  2. Skip\nenter continue · esc skip');
 assert.equal(menu.kind, 'update'); assert.deepEqual(menu.options, []);
});
test('keeps advanced reasoning and its usage warning in chat', () => {
 const menu = parseAgentMenu('Advanced Reasoning\n⚠ Consumes usage limits faster\n\n› 1. Max  More quality · higher usage\n  2. Ultra  Multiple agents · highest usage\nenter default · s session · esc back');
 assert.equal(menu.kind, 'effort');
 assert.equal(menu.detail, '⚠ Consumes usage limits faster');
 assert.equal(menu.options[1].label, 'Ultra');
});
test('known development setup keeps the full warning and never becomes a model setting', () => {
 const value = 'WARNING: Loading development channels\n--dangerously-load-development-channels is for local channel development only.\nDo not use downloaded channels.\nChannels: plugin:test\n❯ 1. I am using this for local development\n  2. Exit\nEnter to confirm · Esc to cancel';
 const menu = parseAgentMenu(value);
 assert.equal(menu.kind, 'setup'); assert.match(menu.detail, /Do not use downloaded channels/);
 assert.equal(menu.options[1].label, 'Exit');
 assert.equal(parseAgentMenu(value.replace('I am using this for local development', 'Allow access')), undefined);
 assert.equal(parseAgentMenu(value + '\n❯ '), undefined);
});
