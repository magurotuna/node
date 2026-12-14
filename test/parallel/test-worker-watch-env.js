'use strict';
const common = require('../common');
const assert = require('assert');
const { spawn } = require('child_process');
const { Worker, isMainThread, parentPort } = require('worker_threads');

if (!isMainThread) {
  parentPort.postMessage('first');
  parentPort.postMessage('second');
  return;
}

if (process.argv[2] === 'child') {
  // Trace only the receiving thread.
  const worker = new Worker(__filename, { execArgv: [] });
  worker.on('message', common.mustCall(2));
  return;
}

for (const ipc of [false, true]) {
  const child = spawn(process.execPath, ['--trace-env-js-stack', __filename, 'child'], {
    env: { ...process.env, WATCH_REPORT_DEPENDENCIES: undefined },
    stdio: ['ignore', 'ignore', 'pipe', ipc ? 'ipc' : 'ignore'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('close', common.mustCall((code) => {
    assert.strictEqual(code, 0, stderr);
    // Exclude reads by the module loaders during startup.
    const reads = stderr.split('[--trace-env]').filter((entry) =>
      entry.includes('get "WATCH_REPORT_DEPENDENCIES"') &&
      entry.includes('node:internal/worker:'));
    assert.strictEqual(reads.length, ipc ? 1 : 0);
  }));
}
