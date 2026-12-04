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
 assert.throws(() => commandInput(view, { action: 'key', key: 'enter' }), /listed options/);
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

test('Codex questions expose progress and a real free-text alternative without old chat', () => {
 const screen = 'Earlier chat\nQuestion 1/2 (2 unanswered)\nWhich view?\n\n› 1. Canvas  See all chats\n  2. Focus  One chat\n  3. None of the above  Optionally, add details in notes (tab)\n\ntab to add notes | enter to submit answer | esc to interrupt';
 const view = commandView(session,screen);
 assert.equal(view.question,'Which view?');assert.equal(view.inputMode,'notes');assert.deepEqual(view.progress,{current:1,total:2});assert.equal(view.options[2].input,true);
 const typing = commandView(session,screen.replace('› 1.', '  1.').replace('  3.', '› 3.').replace('\ntab to', '\n› Canvas first\n  and Focus later\n\ntab to'));
 assert.equal(typing.question,view.question);assert.deepEqual(typing.options.map(o=>o.label),view.options.map(o=>o.label));
});
test('Codex freeform questions show just the question and accept multiline text', () => {
 const view = commandView(session,'Question 1/1 (1 unanswered)\nShare details.\n\n› Type your answer (optional)\n\nenter to submit answer | esc to interrupt');
 assert.equal(view.question,'Share details.');assert.equal(view.canReply,true);
 assert.deepEqual(commandInput(view,{action:'reply',text:'Line one\nLine two'}),['\x1b[200~Line one\nLine two\x1b[201~','\r']);
});
test('normal assistant prose and a pending native draft never become answer forms', () => {
 const view = commandView({...session,agentId:'claude'},'Choose which item you want:\n1. Canvas\n2. Focus\n❯ yes delete that section\nshift+tab to cycle');
 assert.equal(view.options.length,0);assert.equal(view.canReply,false);
});
test('warnings after an option list remain visible and invalidate the answer', () => {
 const screen='Would you like to run this command?\n› 1. Yes\n  2. No\n\nThis will delete files.\nEnter to select · Esc to cancel';
 const view=commandView(session,screen);assert.match(view.question,/This will delete files/);
 assert.notEqual(view.question,commandView(session,screen.replace('delete files','grant access')).question);
});

test('Claude card ignores old numbered lists and live status changes but keeps warnings and progress', () => {
 const claude = {...session, agentId:'claude'};
 const screen = `Earlier answer\n1. A previous list\n2. More old text\n────────────────────────────────────\n←  ☐ View  ☐ Details  ✔ Submit  →\nWhich view?\n❯ 1. Canvas\n     See all chats\n  2. Focus\n     One chat\n  3. Type something.\n────────────────────────────────────\n  4. Chat about this\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n⌨️ here ⏳1 ● tracking`;
 const first = commandView(claude, screen);
 assert.equal(first.question, 'Which view?');
 assert.deepEqual(first.progress, {current:1, total:2});
 assert.deepEqual(first.options.map(o=>o.label), ['Canvas','Focus','Type something.','Chat about this']);
 const repaint = screen.replace('⏳1', '⏳2').replace('❯ 1.', '  1.').replace('  2. Focus', '❯ 2. Focus');
 assert.equal(first.version, commandView(claude, repaint).version);
 const typedRow = screen.replace('❯ 1.', '  1.').replace('  3. Type', '❯ 3. Type')
   .replace('Enter to select · Tab/Arrow keys to navigate · Esc to cancel', 'Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in VS Code · Esc\nto cancel');
 assert.equal(first.version, commandView(claude, typedRow).version, '80-column Claude editor hint wraps when Other gains focus');
 assert.notEqual(first.version, commandView(claude, screen.replace('Which view?', 'Which view?\nThis will close your chats.')).version);
 assert.notEqual(first.version, commandView(claude, screen.replace('☐ View', '☒ View')).version);
 assert.notEqual(first.version, commandView({...claude, pty:{pid:99}}, screen).version);
});

// Claude Code 2.1 asks to trust a new folder with choices that carry no numbers.
const trust = [
 "user@mac project % command claude --plugin-dir '/Users/user/.openui/claude-code-plugin' --model 'haiku'",
 '',
 ' Accessing workspace:',
 '',
 ' /Users/user/project',
 '',
 ' Quick safety check: Is this a project you created or one you trust?',
 '',
 " Claude Code'll be able to read, edit, and execute files here.",
 '',
 ' ❯ No, exit',
 '   Yes, I trust this folder',
 '',
 ' Enter to confirm · Esc to cancel',
].join('\n');
test('Claude folder trust becomes two answer buttons, without the launch command above it', () => {
 const view = commandView({ agentId: 'claude', pty: {}, createdAt: '2020-01-01' }, trust, 'Command');
 assert.equal(view.control.canSend, false);
 assert.deepEqual(view.options.map(option => [option.id, option.label, option.selected]), [['1', 'No, exit', true], ['2', 'Yes, I trust this folder', false]]);
 assert.match(view.question, /^Accessing workspace:/);
 assert.doesNotMatch(view.question, /plugin-dir|No, exit|Enter to confirm/);
});
test('unnumbered prose under a cursor glyph is never offered as a choice', () => {
 // No confirm footer, so nothing here is interactive.
 const prose = ' Notes\n ❯ first thought\n   second thought\n';
 assert.deepEqual(commandView({ agentId: 'claude', pty: {}, createdAt: '2020-01-01' }, prose, 'Command').options, []);
 // Codex keeps its own numbered forms; the unnumbered rule is Claude's.
 assert.deepEqual(commandView({ agentId: 'codex', pty: {}, codexSessionId: 'x', createdAt: '2020-01-01' }, trust, 'Command').options, []);
});
test('a greyed suggestion is not read as a command being typed', () => {
 const rule = '─'.repeat(60);
 const shown = `⏺ Done.\n${rule}\n❯ /compact the chat\n${rule}\n  ? for shortcuts`;
 const typed = `⏺ Done.\n${rule}\n❯\n${rule}\n  ? for shortcuts`;
 const view = commandView({ agentId: 'claude', pty: {}, claudeSessionId: 'id', createdAt: '2020-01-01' }, shown, 'Command', typed);
 assert.equal(view.control.phase, 'ready');
 assert.equal(view.browsing, false);
});
