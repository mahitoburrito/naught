import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';

test('file worker terminates its engine when the parent connection disappears', { timeout: 10000 }, async () => {
  const worker = fork('dist/electron/server/services/syncthingWorker.js', [process.execPath, '-e', 'process.stdout.write(String(process.pid)); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let enginePid;
  try {
    enginePid = await new Promise((resolve, reject) => { worker.stdout.once('data', data => resolve(Number(data.toString().trim()))); worker.once('error', reject); });
    assert.ok(enginePid > 0); process.kill(enginePid, 0);
    const exited = new Promise(resolve => worker.once('exit', resolve));
    worker.disconnect(); await exited;
    assert.throws(() => process.kill(enginePid, 0), /ESRCH/);
  } finally { if (worker.connected) worker.disconnect(); if (worker.exitCode === null) worker.kill('SIGTERM'); }
});

test('file worker terminates its engine when permission renewals stop', { timeout: 16000 }, async () => {
  const worker = fork('dist/electron/server/services/syncthingWorker.js', [process.execPath, '-e', 'process.stdout.write(String(process.pid)); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let enginePid;
  try {
    enginePid = await new Promise((resolve, reject) => { worker.stdout.once('data', data => resolve(Number(data.toString().trim()))); worker.once('error', reject); });
    worker.send('permissions-current');
    const started = Date.now(); await new Promise(resolve => worker.once('exit', resolve));
    assert.ok(Date.now() - started < 14000);
    assert.throws(() => process.kill(enginePid, 0), /ESRCH/);
  } finally { if (worker.connected) worker.disconnect(); if (worker.exitCode === null) worker.kill('SIGTERM'); }
});
