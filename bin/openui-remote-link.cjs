#!/usr/bin/env node
// One-time, local host setup. No browser/API can submit tunnel credentials,
// arbitrary ports or services. Existing DNS records are never overwritten.
const { existsSync, readFileSync, unlinkSync, mkdirSync, chmodSync, lstatSync } = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { fixedLinkHostname, fixedLinkConfig, readFixedLink, saveFixedLink, writePrivateLinkFile } = require('../dist/electron/server/services/fixedMultiplayerLink.js');
const exec = promisify(execFile);
const binary = () => ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'].find(existsSync) || 'cloudflared';
function connectorEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('TUNNEL_') || key.startsWith('CF_') || key.startsWith('CLOUDFLARE_')) delete env[key];
  return env;
}
function privatePending(directory) {
  const path = join(directory, 'remote-link-pending.json');
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192 || process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('The pending remote link must be private');
  try { return fixedLinkConfig(JSON.parse(readFileSync(path, 'utf8'))); }
  catch { throw Error('The pending remote link is invalid'); }
}
async function setupRemoteLink(hostname, options = {}) {
  hostname = fixedLinkHostname(hostname);
  const directory = resolve(options.directory || process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), '.openui-multiplayer'));
  const connector = options.binary || binary(), certificate = options.certificate || join(homedir(), '.cloudflared/cert.pem'), env = connectorEnvironment();
  const saved = readFixedLink(directory);
  let config = saved || privatePending(directory);
  if (config && config.hostname !== hostname) throw Error(`This OpenUI host already has a link for ${config.hostname}. Keep that address or use a separate gateway directory.`);
  if (saved) { saveFixedLink(directory, { ...saved, enabled: true }); return { address: `https://${hostname}/multiplayer`, saved: true, reconnectsWithOpenUI: true }; }
  if (!existsSync(certificate)) {
    if (options.nonInteractive) throw Error('Sign in to Cloudflare first: cloudflared tunnel login');
    console.log('Sign in to the Cloudflare account for your domain. The browser will open once.');
    await new Promise((resolveLogin, reject) => {
      const child = spawn(connector, ['tunnel', 'login'], { env, stdio: 'inherit' });
      child.once('error', () => reject(Error('Install cloudflared before setting up the remote link')));
      child.once('exit', code => code === 0 ? resolveLogin() : reject(Error('Cloudflare sign-in did not finish')));
    });
    if (!existsSync(certificate)) throw Error('Cloudflare sign-in did not save a certificate');
  }
  const command = async (args, step) => {
    try { return await exec(connector, ['tunnel', '--origincert', certificate, ...args], { env, timeout: 60000, maxBuffer: 256 * 1024 }); }
    catch { throw Error(`${step} did not finish. No existing DNS record was replaced. Run the same setup command to retry.`); }
  };
  if (!config) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw Error('Use a private OpenUI directory');
    chmodSync(directory, 0o700);
    const preparation = join(directory, 'remote-link-setup.json'), credentialsFile = join(directory, 'remote-link-created.json');
    let plan;
    if (existsSync(preparation)) { try { plan = JSON.parse(readFileSync(preparation, 'utf8')); } catch { throw Error('The pending remote link setup is invalid'); } }
    if (plan && (plan.hostname !== hostname || !/^openui-[a-f0-9-]{36}$/.test(plan.name))) throw Error('Finish the existing remote link setup first');
    if (!plan) { plan = { hostname, name: `openui-${randomUUID()}` }; writePrivateLinkFile(directory, 'remote-link-setup.json', plan); }
    if (!existsSync(credentialsFile)) await command(['create', '--output', 'json', '--credentials-file', credentialsFile, plan.name], 'Creating the OpenUI tunnel');
    try { config = fixedLinkConfig({ version: 1, hostname, enabled: true, credentials: JSON.parse(readFileSync(credentialsFile, 'utf8')) }); }
    catch { throw Error('Cloudflare did not save valid credentials for this tunnel'); }
    writePrivateLinkFile(directory, 'remote-link-pending.json', config);
    unlinkSync(credentialsFile);
  }
  // Do not pass --overwrite-dns, or inherit its environment equivalent.
  await command(['route', 'dns', config.credentials.TunnelID, hostname], 'Connecting the hostname');
  saveFixedLink(directory, { ...config, enabled: true });
  try { unlinkSync(join(directory, 'remote-link-pending.json')); } catch {}
  try { unlinkSync(join(directory, 'remote-link-setup.json')); } catch {}
  return { address: `https://${hostname}/multiplayer`, saved: true, reconnectsWithOpenUI: true };
}
async function main(args) {
  const command = args.shift(), options = {};
  const hostname = command === 'setup' ? args.shift() : undefined;
  while (args.length) {
    const key = args.shift(), value = args.shift();
    if (!value || !['--directory', '--cloudflared'].includes(key)) throw Error('Use: openui-remote-link setup openui.prbe.ai [--directory PATH]');
    options[key === '--directory' ? 'directory' : 'binary'] = value;
  }
  if (command === 'setup') console.log(JSON.stringify(await setupRemoteLink(hostname, options)));
  else if (command === 'inspect') {
    const config = readFixedLink(resolve(options.directory || process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), '.openui-multiplayer')));
    console.log(JSON.stringify(config ? { configured: true, address: `https://${config.hostname}/multiplayer`, enabled: config.enabled } : { configured: false }));
  } else throw Error('Use: openui-remote-link setup openui.prbe.ai [--directory PATH]');
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { setupRemoteLink };
