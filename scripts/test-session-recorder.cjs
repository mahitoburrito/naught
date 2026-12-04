// The session recording keeps the shape of every agent's work (start, prompts,
// tools, turns with a duration, what needs a person), survives a restart, and
// is removed with its chat.
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, appendFileSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'pane-recording-'));
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_QUIET = '1';
const recorder = require('../dist/electron/server/services/sessionRecorder.js');
const file = id => join(process.env.OPENUI_DATA_DIR, 'recordings', `${id}.jsonl`);
try {
  const t = 1_800_000_000_000;
  recorder.recordEvent('a', 'created', { at: t, agentId: 'claude', name: 'Fix login', cwd: '/projects/app' });
  recorder.recordPrompt('a', 'Fix   the login\nspinner', 'chat', 0, t + 1);
  // The agent's own hook reports the same message: one line, not two.
  recorder.recordPrompt('a', 'Fix the login spinner', 'terminal', 0, t + 2);
  // First sighting is not a change. Work then spans running and tool_calling.
  recorder.observeStatus('a', 'idle', t + 3);
  recorder.observeStatus('a', 'running', t + 1000);
  recorder.observeStatus('a', 'running', t + 1500);
  recorder.recordTool('a', 'Edit', t + 2000);
  recorder.recordTool('a', 'Edit', t + 2200); // same tool inside a second
  recorder.observeStatus('a', 'tool_calling', t + 2500);
  recorder.observeStatus('a', 'idle', t + 61_000);
  recorder.observeStatus('a', 'running', t + 70_000);
  recorder.observeStatus('a', 'waiting_input', t + 75_000);
  recorder.recordEvent('b', 'created', { at: t + 500, agentId: 'codex', name: 'Write tests' });

  const a = recorder.readRecordings({ sessionId: 'a' });
  const kinds = a.map(event => event.type).reverse();
  assert.deepEqual(kinds, ['created', 'prompt', 'status', 'tool', 'status', 'turn', 'status', 'status', 'turn']);
  const prompt = a.find(event => event.type === 'prompt');
  assert.equal(prompt.text, 'Fix the login spinner');
  assert.equal(prompt.source, 'chat');
  const turns = a.filter(event => event.type === 'turn').reverse();
  assert.deepEqual(turns.map(turn => [turn.durationMs, turn.outcome]), [[60_000, 'finished'], [5_000, 'needs_input']]);
  assert.equal(a.filter(event => event.type === 'tool').length, 1);

  // All sessions, newest first, with since and limit.
  const all = recorder.readRecordings();
  assert.equal(all[0].at, t + 75_000);
  assert.ok(all.some(event => event.sessionId === 'b'));
  for (let index = 1; index < all.length; index++) assert.ok(all[index - 1].at >= all[index].at);
  assert.equal(recorder.readRecordings({ limit: 2 }).length, 2);
  assert.ok(recorder.readRecordings({ since: t + 61_000 }).every(event => event.at > t + 61_000));

  // A restart forgets memory, not the file. A torn last line is skipped.
  recorder.resetRecorderMemory();
  appendFileSync(file('a'), '{"v":1,"at":');
  assert.equal(recorder.readRecordings({ sessionId: 'a' }).length, a.length);
  recorder.observeStatus('a', 'waiting_input', t + 80_000); // first sighting again: nothing written
  assert.equal(recorder.readRecordings({ sessionId: 'a' }).length, a.length);

  // Long text is cut; a busy agent cannot grow a file without bound.
  recorder.recordPrompt('c', 'x'.repeat(5000), 'chat', 0, t);
  assert.equal(recorder.readRecordings({ sessionId: 'c' })[0].text.length, 600);
  for (let index = 0; index < 9000; index++) recorder.recordEvent('big', 'tool', { at: t + index, tool: 'Bash', text: 'y'.repeat(400) });
  assert.ok(statSync(file('big')).size < 2.4 * 1024 * 1024, 'recording is trimmed');
  assert.equal(recorder.readRecordings({ sessionId: 'big', limit: 1 })[0].at, t + 8999);

  // Only a plain session id names a recording; a path never does.
  assert.equal(recorder.recordEvent('../state', 'created'), null);
  assert.deepEqual(recorder.readRecordings({ sessionId: '../state' }), []);
  recorder.deleteRecording('../state');

  // A deleted chat leaves nothing behind.
  assert.equal(existsSync(file('a')), true);
  recorder.deleteRecording('a');
  assert.equal(existsSync(file('a')), false);
  assert.deepEqual(recorder.readRecordings({ sessionId: 'a' }), []);
  // Its terminal reports the exit a moment after the delete: still nothing.
  assert.equal(recorder.recordEvent('a', 'exited', { status: '1' }), null);
  recorder.observeStatus('a', 'disconnected');
  recorder.recordPrompt('a', 'late', 'chat');
  assert.equal(existsSync(file('a')), false);
  assert.ok(readFileSync(file('b'), 'utf8').includes('Write tests'));
  // Tools and prompts read from an agent's transcript (Codex has no hooks).
  // The first read takes only the turn in progress; each entry is written once.
  const done = { status: 'complete' }, live = { status: 'working' };
  const stamp = offset => new Date(t + offset).toISOString();
  const transcript = [
    { id: 'u0', role: 'user', text: 'Old question', timestamp: stamp(0), turn: done },
    { id: 't0', role: 'tool', toolName: 'Read', timestamp: stamp(1000), turn: done },
    { id: 'u1', role: 'user', text: 'Add a retry', timestamp: stamp(60_000), turn: live },
    { id: 't1', role: 'tool', toolName: 'shell', timestamp: stamp(61_000), turn: live },
  ];
  recorder.recordTranscript('codex', transcript, t + 62_000);
  recorder.recordTranscript('codex', transcript, t + 63_000);
  recorder.recordTranscript('codex', [...transcript, { id: 't2', role: 'tool', toolName: 'apply_patch', timestamp: stamp(64_000), turn: live }, { id: 'a1', role: 'assistant', text: 'Done', turn: live }], t + 65_000);
  assert.deepEqual(recorder.readRecordings({ sessionId: 'codex' }).reverse().map(event => [event.type, event.tool || event.text, event.at - t]),
    [['prompt', 'Add a retry', 60_000], ['tool', 'shell', 61_000], ['tool', 'apply_patch', 64_000]]);
  // A message sent from Pane's composer is not written again from the transcript.
  recorder.recordPrompt('codex', 'Now add a test', 'chat', 0, t + 120_000);
  recorder.recordTranscript('codex', [{ id: 'u2', role: 'user', text: 'Now add a test [file: /tmp/a.png]', timestamp: stamp(120_400), turn: live }], t + 121_000);
  assert.equal(recorder.readRecordings({ sessionId: 'codex' }).filter(event => event.type === 'prompt').length, 2);
  // After a restart the same transcript adds nothing.
  recorder.resetRecorderMemory();
  recorder.recordTranscript('codex', transcript.map(entry => ({ ...entry, turn: done })), t + 200_000);
  assert.equal(recorder.readRecordings({ sessionId: 'codex' }).length, 4);
  // A turn cut short by quitting stays "working" in the transcript. A restart
  // must not write its tools and prompt a second time; new work still lands.
  recorder.resetRecorderMemory();
  recorder.recordTranscript('codex', transcript, t + 300_000);
  recorder.recordTranscript('codex', [...transcript, { id: 't2', role: 'tool', toolName: 'apply_patch', timestamp: stamp(64_000), turn: live }], t + 301_000);
  assert.equal(recorder.readRecordings({ sessionId: 'codex' }).length, 4);
  recorder.recordTranscript('codex', [...transcript, { id: 't9', role: 'tool', toolName: 'shell', timestamp: stamp(302_000), turn: live }], t + 303_000);
  assert.equal(recorder.readRecordings({ sessionId: 'codex' }).length, 5);
  // Gemini: prompts and tools come from its own chat file. A message line is
  // rewritten as tools finish, its bookkeeping tool is left out, and only the
  // chat started after this Pane session is used.
  const gemini = require('../dist/electron/server/services/geminiRecording.js');
  const home = join(temporary, 'home'), chats = join(home, '.gemini', 'tmp', 'app', 'chats');
  mkdirSync(chats, { recursive: true });
  writeFileSync(join(home, '.gemini', 'projects.json'), JSON.stringify({ projects: { '/projects/app': 'app' } }));
  const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(join(chats, 'session-old.jsonl'), jsonl([{ sessionId: 'old', startTime: stamp(-3_600_000) }, { id: 'x', type: 'user', timestamp: stamp(-3_500_000), content: [{ text: 'Earlier chat' }] }]));
  const call = (id, name, displayName, status) => ({ id, name, displayName, status, timestamp: stamp(402_000), args: { secret: 'never read' }, result: [{ big: 'output' }] });
  writeFileSync(join(chats, 'session-new.jsonl'), jsonl([
    { sessionId: 'new', startTime: stamp(400_000) },
    { id: 'm1', type: 'user', timestamp: stamp(401_000), content: [{ text: 'List the' }, { text: 'files' }] },
    { id: 'm2', type: 'gemini', timestamp: stamp(402_000), content: '', toolCalls: [call('c1', 'list_directory', 'ReadFolder', 'pending'), call('c0', 'update_topic', 'Update Topic Context', 'success')] },
    { $set: { lastUpdated: stamp(403_000) } },
    { id: 'm2', type: 'gemini', timestamp: stamp(402_000), content: 'Here they are', toolCalls: [call('c1', 'list_directory', 'ReadFolder', 'success'), call('c2', 'run_shell_command', 'run_shell_command', 'error')] },
    'not json',
  ].map(row => row)).replace('"not json"', 'not json'));
  const geminiSession = { cwd: '/projects/app', createdAt: stamp(399_000) };
  assert.equal(gemini.findGeminiChatFile('g', geminiSession, home), join(chats, 'session-new.jsonl'));
  assert.equal(gemini.findGeminiChatFile('g2', { cwd: '/projects/other', createdAt: stamp(0) }, home), null);
  const read = () => gemini.readGeminiEntries('g', geminiSession, home);
  assert.deepEqual(read().map(entry => [entry.role, entry.toolName || entry.text]), [['user', 'List the files'], ['tool', 'ReadFolder'], ['tool', 'run_shell_command']]);
  assert.ok(!JSON.stringify(read()).includes('never read') && !JSON.stringify(read()).includes('output'));
  recorder.recordTranscript('g', read(), t + 410_000);
  recorder.recordTranscript('g', read(), t + 411_000);
  recorder.resetRecorderMemory(); gemini.resetGeminiChatFiles();
  recorder.recordTranscript('g', read(), t + 412_000);
  assert.deepEqual(recorder.readRecordings({ sessionId: 'g' }).reverse().map(event => [event.type, event.tool || event.text]), [['prompt', 'List the files'], ['tool', 'ReadFolder'], ['tool', 'run_shell_command']]);
  // Startup removes recordings whose chat is gone, and nothing else.
  recorder.recordEvent('orphan', 'created', { name: 'Left behind' });
  assert.equal(recorder.pruneRecordings(['b', 'c', 'big', 'codex', 'g']), 1);
  assert.equal(existsSync(file('orphan')), false);
  assert.equal(existsSync(file('b')), true);
  console.log('session recorder: ok');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
