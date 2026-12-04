import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAgentScreen, readAgentControl, readAgentDisplayStatus, readAgentScreenDetail, recordAgentOutput, resetAgentScreen, resumeAgentCommand } from '../dist/electron/server/services/agentChatControl.js';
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

// Claude Code 2.1 draws its prompt between two rules, with its mode line below.
const rule = '─'.repeat(80);
const claudeBox = (prompt, above = '⏺ Done.\n\n✻ Churned for 8s · done 12:01 PM\n') => `${above}\n${rule}\n❯ ${prompt}\n${rule}\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;
const claude = (extra = {}) => ({ ...make(), agentId: 'claude', createdAt: new Date(0).toISOString(), ...extra });

test('a greyed suggestion in Claude\'s prompt is not typed text: chat stays ready', async () => {
  // After a reply Claude offers the next message in grey. Read as typed text it
  // used to block every chat with "The agent needs attention".
  const session = claude({ claudeSessionId: 'id', outputBuffer: [`⏺ Done.\r\n\r\n${rule}\r\n❯\u00a0\x1b[2myes go ahead build the test scene\x1b[0m\r\n${rule}\r\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`] });
  const screen = await readAgentScreenDetail(session);
  assert.match(screen.text, /yes go ahead build the test scene/);
  assert.doesNotMatch(screen.typed, /yes go ahead/);
  const control = await readAgentControl(session);
  assert.equal(control.phase, 'ready');
  assert.equal(control.canSend, true);
  assert.equal(await readAgentDisplayStatus(session), 'idle');
  resetAgentScreen(session);
});

test('words really typed into Claude\'s prompt are named, not called a fault', async () => {
  const session = claude({ claudeSessionId: 'id', outputBuffer: [`${rule}\r\n❯\u00a0\x1b[38;2;255;255;255mhalf a thought\x1b[0m\r\n${rule}\r\n  ? for shortcuts`] });
  const control = await readAgentControl(session);
  assert.equal(control.title, 'Unsent text in the console');
  assert.equal(control.canSend, false);
  resetAgentScreen(session);
});

test('a reply that quotes dialog words above the prompt box does not block chat', () => {
  for (const reply of ['You can allow this later.', 'Press esc to cancel the build.', 'Do you trust the result?', 'It says not logged in for the old key.', 'Enter to select a model.']) {
    const control = classifyAgentScreen(claude({ claudeSessionId: 'id' }), claudeBox('', `⏺ ${reply}\n\n\n\n\n\n✻ Churned for 8s · done 12:01 PM\n`));
    assert.equal(control.phase, 'ready', reply);
    assert.equal(control.canSend, true, reply);
  }
});

test('a new Claude model name still starts ready before the first message', () => {
  const header = ' Claude Code v2.1.332\n Fable 5.2 with xhigh effort · Claude Max\n ~/Probe\n';
  const control = classifyAgentScreen(claude(), claudeBox('Try "fix lint errors"', header));
  assert.equal(control.phase, 'ready');
  assert.equal(control.canSend, true);
});

test('Claude stays sendable while it works, and dialogs still gate chat', () => {
  const working = `⏺ Reading files\n\n· Wrangling… (12m 5s · ↓ 28.7k tokens)\n\n${rule}\n❯ \n${rule}\n  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt`;
  const busy = classifyAgentScreen(claude({ claudeSessionId: 'id' }), working);
  assert.equal(busy.phase, 'working'); assert.equal(busy.canSend, true);
  const question = `▔▔▔▔\n   Switch model?\n\n   ❯ 1. Yes, switch to Fable 5.1\n     2. No, go back`;
  const choice = classifyAgentScreen(claude({ claudeSessionId: 'id' }), question);
  assert.equal(choice.title, 'The agent needs your choice'); assert.equal(choice.canSend, false);
  const approval = `Bash command\n  rm -rf build\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel · Tab to amend`;
  assert.equal(classifyAgentScreen(claude({ claudeSessionId: 'id' }), approval).canSend, false);
  const signedOut = `           Not logged in · Run /login\n${rule}\n❯ \n${rule}\n  ⏵⏵ auto mode on`;
  const login = classifyAgentScreen(claude({ claudeSessionId: 'id' }), signedOut);
  assert.equal(login.title, 'Sign in to continue'); assert.equal(login.canSend, true);
});
