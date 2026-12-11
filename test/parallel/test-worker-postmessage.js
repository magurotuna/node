'use strict';

const common = require('../common');
const assert = require('assert');
const { fork, spawnSync } = require('child_process');
const {
  MessagePort,
  Worker,
  isMainThread,
  parentPort,
} = require('worker_threads');

if (!isMainThread) {
  parentPort.on('message', (msg) => {
    if (msg === 'done') {
      parentPort.close();
      return;
    }
    parentPort.postMessage(msg);
  });
  return;
}

if (process.argv[2] === 'trace-direct') {
  const worker = new Worker(__filename);
  let count = 0;
  worker.on('message', common.mustCall(() => {
    if (++count < 5) {
      worker.postMessage(count);
    } else {
      worker.postMessage('done');
    }
  }, 5));
  worker.postMessage(0);
  return;
}

if (process.argv[2] === 'trace-fork-child') {
  const worker = new Worker(__filename);
  let count = 0;
  worker.on('message', common.mustCall(() => {
    if (++count < 5) {
      worker.postMessage(count);
    } else {
      worker.postMessage('done');
      process.disconnect();
    }
  }, 5));
  worker.postMessage(0);
  return;
}

assert.strictEqual(Worker.prototype.postMessage.name, 'postMessage');
assert.strictEqual(Worker.prototype.postMessage.length, 0);
assert.deepStrictEqual(
  Object.getOwnPropertyDescriptor(Worker.prototype.postMessage, 'length'),
  { value: 0, writable: false, enumerable: false, configurable: true },
);

// Verify 0, 1, 2, and 3+ argument paths and post-exit no-op behavior.
{
  const worker = new Worker(__filename);

  assert.throws(() => worker.postMessage(), {
    name: 'TypeError',
    code: 'ERR_MISSING_ARGS',
  });

  const forwardedLengths = [];
  const origPostMessage = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function(...args) {
    forwardedLengths.push(args.length);
    return Reflect.apply(origPostMessage, this, args);
  };

  const ab = new ArrayBuffer(8);
  new Uint8Array(ab)[0] = 42;

  try {
    assert.strictEqual(worker.postMessage(undefined), undefined);
    assert.strictEqual(worker.postMessage('one-arg'), undefined);
    assert.strictEqual(worker.postMessage(ab, [ab]), undefined);
    assert.strictEqual(ab.byteLength, 0);
    assert.strictEqual(
      worker.postMessage('three-args', undefined, 'extra'),
      undefined,
    );
  } finally {
    MessagePort.prototype.postMessage = origPostMessage;
  }

  assert.deepStrictEqual(forwardedLengths, [1, 1, 2, 3]);

  const received = [];
  worker.on('message', common.mustCall((msg) => {
    received.push(msg);
    if (received.length === 4) {
      assert.strictEqual(received[0], undefined);
      assert.strictEqual(received[1], 'one-arg');
      assert.strictEqual(new Uint8Array(received[2])[0], 42);
      assert.strictEqual(received[3], 'three-args');
      worker.postMessage('done');
    }
  }, 4));

  worker.on('exit', common.mustCall((code) => {
    assert.strictEqual(code, 0);
    assert.strictEqual(worker.postMessage('after-exit'), undefined);
  }));
}

// Non-IPC processes must not read WATCH_REPORT_DEPENDENCIES in internal/worker.
{
  const env = { ...process.env };
  delete env.WATCH_REPORT_DEPENDENCIES;
  const res = spawnSync(
    process.execPath,
    ['--trace-env-js-stack', __filename, 'trace-direct'],
    { env, encoding: 'utf8' },
  );
  assert.strictEqual(res.status, 0);
  const workerEnvReads = res.stderr.match(/1: node:internal\/worker:/g) ?? [];
  assert.strictEqual(workerEnvReads.length, 0);
}

// IPC child processes must read WATCH_REPORT_DEPENDENCIES in internal/worker
// at most one time across multiple worker messages.
{
  const env = { ...process.env };
  delete env.WATCH_REPORT_DEPENDENCIES;
  const child = fork(__filename, ['trace-fork-child'], {
    env,
    execArgv: ['--trace-env-js-stack'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.on('exit', common.mustCall((code) => {
    assert.strictEqual(code, 0);
    const workerEnvReads = stderr.match(/1: node:internal\/worker:/g) ?? [];
    assert.strictEqual(workerEnvReads.length, 1);
  }));
}
