import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAgentScreen, readAgentControl, readAgentDisplayStatus, recordAgentOutput, resetAgentScreen, resumeAgentCommand } from '../dist/electron/server/services/agentChatControl.js';
const ready = '>_ OpenAI Codex\r\nGPT-6-Astra · ~\r\n› Ask Codex to do anything\r\n? for shortcuts';
const make = () => ({ pty: {}, agentId: 'codex', status: 'idle', createdAt: new Date().toISOString(), outputBuffer: [ready] });
test('native screen handles cursor replacement, not stale scrollback warnings', async () => {
  const session = make();
  assert.equal((await readAgentControl(session)).canSend, true);
  recordAgentOutput(session, '\x1b[2J\x1b[HSign in with ChatGPT\r\nPress enter to confirm');
  assert.equal((await readAgentControl(session)).phase, 'attention');
  recordAgentOutput(session, '\x1b[2J\x1b[H' + ready);
  assert.equal((await readAgentControl(session)).canSend, true);
  resetAgentScreen(session);
});
test('idle watchdog cannot bypass approvals, menus, or expired login', () => {
  for (const gate of ['Do you trust this folder?', 'Loading development channels', 'Login expired · Please run /login', 'Would you like to run this command?', 'Select model\nEnter to select', 'Update available\nenter continue · esc skip']) {
    const control = classifyAgentScreen(make(), ready + '\n' + gate);
    assert.equal(control.canSend, false, gate);
    assert.equal(control.phase, 'attention', gate);
  }
});
test('offline and slow starts have recovery actions and preserve history', () => {
  assert.equal(classifyAgentScreen({ ...make(), pty: null }, '').canResume, true);
  assert.equal(classifyAgentScreen(make(), '').phase, 'starting');
  assert.equal(classifyAgentScreen({ ...make(), createdAt: new Date(0).toISOString() }, '').phase, 'attention');
  assert.equal(classifyAgentScreen({ ...make(), codexSessionId: 'id' }, 'shell %').canSend, false);
});
test('an unfinished native command blocks chat input even when an old empty prompt is visible', () => {
  const control = classifyAgentScreen(make(), ready + '\n› /status\n/status Show status');
  assert.equal(control.canSend, false);
  assert.equal(control.title, 'Finish your command');
});
test('expired login at an empty prompt allows /login, while a sign-in menu stays gated', () => {
  const session = { ...make(), agentId: 'claude' };
  assert.equal(classifyAgentScreen(session, 'Login expired · Please run /login\n❯ \n? for shortcuts').canSend, true);
  assert.equal(classifyAgentScreen(session, 'Login expired · Please run /login\nSelect login method\n❯ 1. Claude account\nEnter to confirm').canSend, false);
});
test('signed-out status allows login at the current prompt without bypassing login menus', () => {
  const session = { ...make(), agentId: 'claude' };
  const warning = 'Not logged in · Run /login · ✔ Update installed · Restart to update';
  const control = classifyAgentScreen(session, warning + '\n❯ \n  ⏵⏵ auto mode on');
  assert.equal(control.title, 'Sign in to continue');
  assert.equal(control.canSend, true);
  for (const screen of [
    '❯ \n' + warning,
    warning + '\n❯ /model',
    warning + '\n❯ \nSelect login method\n❯ 1. Claude account\nEnter to confirm',
  ]) assert.equal(classifyAgentScreen(session, screen).canSend, false, screen);
});
test('resume uses the exact conversation id, rejects injected shell text', () => {
  const id = '019a2000-0000-7000-8000-000000000000';
  assert.equal(resumeAgentCommand({ ...make(), command: 'codex', codexSessionId: id }), `codex resume ${id}`);
  assert.equal(resumeAgentCommand({ ...make(), agentId: 'claude', command: 'claude', claudeSessionId: id }), `claude --resume ${id}`);
  assert.throws(() => resumeAgentCommand({ ...make(), codexSessionId: '$(touch /tmp/unsafe)' }));
});

test('display status reflects ready, login, busy, and offline screens instead of a live process', async () => {
 const session = { ...make(), status: 'running' };
 assert.equal(await readAgentDisplayStatus(session), 'idle');
 assert.equal(session.status, 'running', 'display status does not change runtime bookkeeping');
 recordAgentOutput(session, '\x1b[2J\x1b[HSelect login method\r\n❯ 1. Claude account\r\nEnter to confirm');
 assert.equal(await readAgentDisplayStatus(session), 'waiting_input');
 recordAgentOutput(session, '\x1b[2J\x1b[HGPT-6-Astra\r\nWorking… esc to interrupt');
 assert.equal(await readAgentDisplayStatus(session), 'running');
 session.pty = null;
 assert.equal(await readAgentDisplayStatus(session), 'disconnected');
 resetAgentScreen(session);
});

test('Claude working footers stay in chat even when the Escape hint is absent', () => {
  const session = { ...make(), agentId: 'claude', claudeSessionId: 'native', createdAt: '2020-01-01', status: 'running' };
  for (const footer of ['✻ Percolating… (4s · ↓ 50 tokens · thought for 4s)', '* Percolating... (14s · ↓ 50 tokens)', '✢ Thinking… (1m 2s · 100 tokens)', '· Moonwalking… (2m 22s · ↓ 1.8k tokens)']) {
    const screen = `Earlier answer\n✻ Crunched for 13s · done 6:44 PM\n❯ Can we get started?\nRunning 1 shell command…\n${footer}\n  Tip: Name your conversations with /rename`;
    const control = classifyAgentScreen(session, screen);
    assert.equal(control.phase, 'working', footer);
    assert.equal(control.canStop, true, footer);
    assert.equal(control.canSend, false, 'the echoed user message is not an empty composer');
    const withComposer = classifyAgentScreen(session, screen + '\n❯\n  ⌨️ here ⏳1 ● tracking\n  ⏵⏵ bypass permissions on · 1 shell · ← 1 agent');
    assert.equal(withComposer.phase, 'working');
    assert.equal(withComposer.canStop, true);
    for (const gate of ['Would you like to run this command?\n❯ 1. Yes\n2. No\nEnter to select', 'Login expired · Please run /login']) {
      assert.equal(classifyAgentScreen(session, screen + '\n' + gate).phase, 'attention', gate);
    }
  }
  assert.equal(classifyAgentScreen(session, 'Done.\n✻ Crunched for 13s · done 6:44 PM\n❯\nshift+tab to cycle').phase, 'ready');
  assert.equal(classifyAgentScreen(session, 'A paragraph about Percolating and elapsed time.').phase, 'attention');
});
