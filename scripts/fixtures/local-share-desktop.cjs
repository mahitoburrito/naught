// Disposable Electron entry point. Production routes, IPC, renderer and runner
// coordinator stay intact. Only model replies, login and folder choice are scripted.
const { app, dialog } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const config = JSON.parse(fs.readFileSync(process.env.OPENUI_TEST_DESKTOP_CONFIG, 'utf8'));
const { repo, root, role } = config;
const exec = promisify(execFile);
app.setPath('userData', join(root, role, 'profile'));
app.on('browser-window-created', (_event, window) => window.webContents.on('devtools-opened', () => window.webContents.closeDevTools()));
const originalFetch = global.fetch;
global.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) { fs.appendFileSync(join(root, 'outside-requests'), url.hostname + '\n'); throw Error('Desktop fixture permits only loopback fetch'); }
  return originalFetch(input, options);
};
(async () => {
  const { offline } = await import(join(repo, 'scripts/fixtures/native-sign-in.mjs'));
  {
    const sourceRoot = join(root, role);
    if ((await exec(config.codex, ['--version'])).stdout.trim() !== 'codex-cli 0.153.4') throw Error('This native fixture needs Codex CLI 0.153.4');
    let replyNumber = 0;
    const model = createServer((req, res) => {
      let raw = ''; req.on('data', chunk => raw += chunk); req.on('end', () => {
        const text = raw.includes('AFTER_CANCEL') ? 'The original chat still works after cancelling.' : (role === 'ash' ? 'Our original local answer.' : 'Mahit has his own original idea.');
        const item = { id: 'reply_' + ++replyNumber, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
        const frames = [{ type: 'response.created', response: { id: 'fixture_' + replyNumber, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { id: 'fixture_' + replyNumber, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }];
        res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
      });
    });
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
    const home = join(sourceRoot, 'source-home'), codexHome = join(home, '.codex'); await fsp.mkdir(codexHome, { recursive: true });
    await fsp.writeFile(join(codexHome, 'config.toml'), `model_provider = "openui_local_fixture"\ncheck_for_update_on_startup = false\n[model_providers.openui_local_fixture]\nname = "Disposable local model"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n[projects.${JSON.stringify(config.originalProject)}]\ntrust_level = "trusted"\n`);
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = [config.codex, '--no-alt-screen', '--dangerously-bypass-approvals-and-sandbox', '-C', config.originalProject, 'ORIGINAL_LOCAL_UI_CHAT'].map(quote).join(' ');
    const terminal = require(join(repo, 'node_modules/node-pty')).spawn('/bin/zsh', ['-f', '-c', command], { name: 'xterm-256color', cwd: config.originalProject, cols: 120, rows: 40, env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, TMPDIR: root, TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
    terminal.onData(data => { if (data.includes('\x1b[6n')) terminal.write('\x1b[1;1R'); });
    terminal.onExit(() => fs.writeFileSync(join(sourceRoot, 'source-exited'), 'yes'));
    const { findLiveCodexTranscript, localProcessInspector, localProcessTree } = require(join(repo, 'dist/electron/server/services/localCodexIdentity.js'));
    let identity;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const rows = await localProcessInspector.processes();
      fs.writeFileSync(join(sourceRoot, 'source-processes.json'), JSON.stringify([...localProcessTree(rows, terminal.pid).values()]));
      identity = await findLiveCodexTranscript(terminal.pid);
      if (identity && fs.readFileSync(identity.path, 'utf8').includes('task_complete')) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!identity) throw Error('Original fixture chat did not start');
    fs.writeFileSync(join(sourceRoot, 'source-identity.json'), JSON.stringify(identity));
    const { sessions } = require(join(repo, 'dist/electron/server/services/sessionManager.js'));
    sessions.set(config.localId, { nodeId: config.nodeId, pty: terminal, customName: role === 'ash' ? 'Original shared idea' : 'Mahit original idea', agentId: 'codex', agentName: 'Codex', cwd: config.originalProject, command: 'codex', createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, codexSessionId: identity.nativeId });
  }
  dialog.showOpenDialog = async (_window, options) => {
    if (!options.message.includes('read and edit this folder') || options.properties.join(',') !== 'openDirectory') throw Error('Missing native project scope');
    fs.appendFileSync(join(root, 'picker-calls'), role + '\n');
    const decision = join(root, role, 'picker-result');
    while (!fs.existsSync(decision)) await new Promise(resolve => setTimeout(resolve, 100));
    const selected = fs.readFileSync(decision, 'utf8'); fs.unlinkSync(decision);
    return { canceled: selected === 'cancel', filePaths: selected === 'cancel' ? [] : [selected] };
  };
  const runner = require(join(repo, 'dist/electron/server/services/desktopLocalRunners.js')), Base = runner.DesktopLocalRunners;
  runner.DesktopLocalRunners = class extends Base {
    constructor(options) {
      super({ ...options, name: role + "'s test computer", provider: config.provider,
        createLogin: async ({ containerId, proxyIP, runnerId }) => {
          fs.appendFileSync(join(root, 'runner-ids'), runnerId + '\n');
          await exec('docker', ['exec', '--user=1000:1000', runnerId, 'node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'only-disposable-ui-login'}));"]);
          await exec('docker', ['exec', '--user=0', runnerId, 'iptables', '-I', 'OUTPUT', '1', '!', '-o', 'lo', '-j', 'DROP']);
          return new (require(join(repo, 'dist/electron/server/services/nativeCodexLogin.js')).NativeCodexLogin)({ containerId, proxyIP });
        }, afterCreateWorkspace: async id => { fs.appendFileSync(join(root, 'runner-ids'), id + '\n'); await offline(id, 'The shared agent kept our conversation.', true, 'save_project_' + id); },
      });
    }
  };
  const prbe = require(join(repo, 'dist/electron/electron/prbe.js')); prbe.initPRBE = () => {}; prbe.cleanupPRBE = () => {};
  require(join(repo, 'dist/electron/electron/main.js'));
})().catch(error => { console.error(error); app.exit(1); });
