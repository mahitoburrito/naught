// "Connect to a Server…" in the real Electron app code: the window that shows
// Pane from a server, through an SSH forward. A stand-in ssh plays the server
// and records how it was called. No real server, agent or browser is used.
const { app, shell } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:net');
const { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const temporary = mkdtempSync(join(tmpdir(), 'pane-server-window-'));
app.setPath('userData', join(temporary, 'user-data'));
app.setName('Pane server window check');
// The test closes and reopens the window; Electron would quit when none is left.
app.on('window-all-closed', () => {});
// Links that leave the server's page go to the normal browser. Note them here
// instead of opening one.
const openedOutside = [];
shell.openExternal = async url => { openedOutside.push(url); };
const { openServerWindow, closeServerWindow } = require('../dist/electron/electron/serverWindow.js');

const freePort = () => new Promise(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const until = async (check, what, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error(`Timed out waiting for ${what}`); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
let window;

async function run() {
  await app.whenReady();
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const calls = join(temporary, 'calls.txt'), pidFile = join(temporary, 'ssh.pid');
  // Stand-in ssh: note the arguments and its pid, then play the forwarded Pane
  // until stopped. The page tries to move the window away as soon as it loads.
  const play = join(temporary, 'ssh.js');
  writeFileSync(play, `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
require('node:http').createServer((q, s) => {
  if (q.headers.host !== 'localhost:${port}') { s.statusCode = 403; s.end(); return; }
  if (q.url === '/leave') { s.writeHead(302, { Location: 'https://example.com/redirected' }); s.end(); return; }
  s.setHeader('Content-Type', 'text/html');
  s.end('<title>Renamed by the page</title><div id="root">Pane from the server ' + q.url + '</div>');
}).listen(${port}, '127.0.0.1');\n`);
  const ssh = join(temporary, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(play)} "$@"\n`);
  chmodSync(ssh, 0o755);
  process.env.PANE_SSH = ssh;

  window = openServerWindow({ show: false });
  const contents = window.webContents;
  const page = script => contents.executeJavaScript(script);
  const formReady = () => until(async () => !contents.isLoading() && contents.getURL().startsWith('data:') && await page('!!document.querySelector("form")'), 'the connect form');
  const submit = async (host, portValue) => {
    await formReady();
    await page(`document.querySelector('[name=host]').value = ${JSON.stringify(host)}; document.querySelector('[name=port]').value = ${JSON.stringify(String(portValue))}; document.querySelector('form').submit(); 0`);
  };
  const problem = () => until(async () => !contents.isLoading() && await page('!!document.querySelector(".problem")'), 'the form to say what is wrong');

  // The window is an ordinary web page: no bridge to the app, no Node.
  const preferences = contents.getLastWebPreferences();
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.ok(!preferences.preload, 'the server window has no preload');
  assert.notEqual(contents.session, require('electron').session.defaultSession, 'the server page has its own cookie jar');
  assert.equal(await contents.session.isPersistent(), true);

  // A new form starts empty, on the usual port.
  await formReady();
  assert.deepEqual(await page('[document.querySelector("[name=host]").value, document.querySelector("[name=port]").value]'), ['', '7968']);

  // Anything that is not a host or a port is refused before ssh ever starts.
  for (const [host, portValue] of [['-oProxyCommand=touch pwned', port], ['host;rm -rf', port], ['me@my-server', 80], ['me@my-server', 'x']]) {
    await submit(host, portValue);
    await problem();
    assert.match(await page('document.querySelector(".problem").textContent'), /does not look like an ssh host|is not a usable port/, `"${host}" on "${portValue}" must be refused`);
    assert.equal(await page('document.querySelector("[name=host]").value'), host, 'what was typed stays in the form');
  }
  assert.equal(existsSync(calls), false, 'ssh never starts for a bad host or port');
  assert.equal(existsSync(join(app.getPath('userData'), 'pane-server-link.json')), false, 'a refused server is not remembered');

  // A real host: one ssh forward, and the window loads the forwarded page.
  await submit('me@my-server', port);
  await until(() => contents.getURL() === `${origin}/` && !contents.isLoading(), 'the forwarded page');
  assert.deepEqual(JSON.parse(readFileSync(calls, 'utf8').trim()), ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-L', `127.0.0.1:${port}:127.0.0.1:${port}`, '--', 'me@my-server']);
  assert.match(await page('document.getElementById("root").textContent'), /Pane from the server/);
  assert.deepEqual(await page('[typeof window.electronAPI, typeof window.require, typeof window.process, typeof window.module]'), ['undefined', 'undefined', 'undefined', 'undefined']);
  assert.equal(window.getTitle(), 'Pane on me@my-server', 'the page cannot rename the window');
  assert.deepEqual(JSON.parse(readFileSync(join(app.getPath('userData'), 'pane-server-link.json'), 'utf8')), { host: 'me@my-server', port });

  // The page can move inside the forwarded address and nowhere else.
  await page('location.href = "/inside"; 0');
  await until(() => contents.getURL() === `${origin}/inside` && !contents.isLoading(), 'a move inside the server');
  for (const [away, opened] of [['https://example.com/away', true], [`http://127.0.0.1:${port}/other-name`, true], ['file:///etc/passwd', false], [`${'http://connect.pane.invalid/'}?host=evil&port=${port}`, true]]) {
    const before = openedOutside.length;
    await page(`location.href = ${JSON.stringify(away)}; 0`);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(contents.getURL(), `${origin}/inside`, `${away} must not replace the server's page`);
    assert.equal(openedOutside.length, before + (opened ? 1 : 0), `${away} goes to the normal browser only if it is a web link`);
  }
  await page('location.href = "/leave"; 0');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(new URL(contents.getURL()).origin, origin, 'a redirect cannot leave the server either');
  await page('window.open("https://example.com/popup"); 0');
  await until(() => openedOutside.includes('https://example.com/popup'), 'a new-window link to go to the normal browser');
  assert.equal(require('electron').BrowserWindow.getAllWindows().length, 1, 'the page cannot open more app windows');
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1, 'the page cannot start another ssh');

  // The link drops (a closed laptop): a plain message, then back by itself.
  const firstSsh = Number(readFileSync(pidFile, 'utf8'));
  process.kill(firstSsh);
  await until(async () => contents.getURL().startsWith('data:') && !contents.isLoading() && /Connection lost/.test(await page('document.body.textContent')), 'the connection-lost message');
  assert.match(await page('document.body.textContent'), /agents on me@my-server keep working/);
  await until(() => contents.getURL() === `${origin}/` && !contents.isLoading(), 'the page to come back by itself');
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 2, 'one new ssh for the reconnect');
  assert.match(await page('document.getElementById("root").textContent'), /Pane from the server/);

  // Closing the window ends its ssh.
  const secondSsh = Number(readFileSync(pidFile, 'utf8'));
  assert.notEqual(secondSsh, firstSsh);
  assert.equal(alive(secondSsh), true);
  window.close();
  await until(() => !alive(secondSsh), 'ssh to stop with the window');

  // The next window starts from the last server, and quitting ends ssh too.
  window = openServerWindow({ show: false });
  const again = window.webContents;
  await until(async () => !again.isLoading() && again.getURL().startsWith('data:') && await again.executeJavaScript('!!document.querySelector("form")'), 'the form again');
  assert.deepEqual(await again.executeJavaScript('[document.querySelector("[name=host]").value, document.querySelector("[name=port]").value]'), ['me@my-server', String(port)]);
  await again.executeJavaScript('document.querySelector("form").submit(); 0');
  await until(() => again.getURL() === `${origin}/` && !again.isLoading(), 'the forwarded page again');
  const thirdSsh = Number(readFileSync(pidFile, 'utf8'));
  closeServerWindow(); // What the app runs when it quits.
  await until(() => !alive(thirdSsh), 'ssh to stop when the app quits');
  assert.equal(window.isDestroyed(), true);

  // With nothing answering, the form comes back and says why.
  writeFileSync(ssh, '#!/bin/sh\necho "Permission denied (publickey)." >&2\nexit 255\n');
  window = openServerWindow({ show: false });
  const refused = window.webContents;
  await until(async () => !refused.isLoading() && refused.getURL().startsWith('data:') && await refused.executeJavaScript('!!document.querySelector("form")'), 'the form a third time');
  await refused.executeJavaScript('document.querySelector("form").submit(); 0');
  await until(async () => !refused.isLoading() && refused.getURL().startsWith('data:') && await refused.executeJavaScript('!!document.querySelector(".problem")'), 'the reason ssh failed');
  assert.match(await refused.executeJavaScript('document.querySelector(".problem").textContent'), /Could not connect to me@my-server[\s\S]*Permission denied \(publickey\)/);
  console.log('Server window passed: no app bridge, bad hosts refused, one ssh forward, locked to the server, reconnect, ssh ends with the window and the app, last server remembered, failure explained.');
}

run().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
  try { closeServerWindow(); } catch {}
  app.exit(code);
}
process.on('exit', () => { try { rmSync(temporary, { recursive: true, force: true }); } catch {} });
setTimeout(() => { console.error('Server window test timed out'); finish(1); }, 90000).unref();
