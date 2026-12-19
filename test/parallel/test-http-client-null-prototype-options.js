'use strict';

const common = require('../common');
const assert = require('node:assert');
const http = require('node:http');

function assertFrozenEmptyProto(opts) {
  const proto = Object.getPrototypeOf(opts);
  assert.notStrictEqual(proto, Object.prototype);
  assert.strictEqual(Object.getPrototypeOf(proto), null);
  assert.deepStrictEqual(Reflect.ownKeys(proto), []);
  assert.strictEqual(Object.isFrozen(proto), true);
  assert.strictEqual('toString' in opts, false);
  assert.throws(() => {
    proto.polluted = true;
  }, TypeError);
}

// Verify Agent.addRequest, Agent.createSocket, and no-path createConnection
// receive options objects with a frozen empty null-prototype chain, and that
// own `__proto__` properties cannot mutate the prototype.
{
  const trickyOpts = Object.defineProperty(
    { hostname: '127.0.0.1', port: 12345, path: '/proto-test' },
    '__proto__',
    {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    },
  );

  // Real http.Agent -> addRequest() + createSocket() -> createConnection()
  const agentWithCC = new http.Agent({ keepAlive: false });
  const expectedProto = Object.getPrototypeOf(agentWithCC.options);
  assertFrozenEmptyProto(agentWithCC.options);

  // ClientRequest with URL + options + signal -> custom Agent.addRequest
  const ac = new AbortController();
  const customAgent = {
    addRequest: common.mustCall((req, opts) => {
      assertFrozenEmptyProto(opts);
      assert.strictEqual(Object.getPrototypeOf(opts), expectedProto);
      assert.strictEqual(Object.hasOwn(opts, '__proto__'), true);
      assert.deepStrictEqual(
        Object.getOwnPropertyDescriptor(opts, '__proto__').value,
        { polluted: true },
      );
      assert.strictEqual(opts.polluted, undefined);
      assert.strictEqual(Object.hasOwn(opts, 'signal'), false);
    }),
  };

  const req1 = new http.ClientRequest(
    'http://127.0.0.1:12345/proto-test',
    { ...trickyOpts, agent: customAgent, signal: ac.signal },
  );
  req1.destroy();

  const origCreateSocket = agentWithCC.createSocket;
  agentWithCC.createSocket = common.mustCall(function(req, opts, cb) {
    assertFrozenEmptyProto(opts);
    assert.strictEqual(Object.getPrototypeOf(opts), expectedProto);
    assert.strictEqual(Object.hasOwn(opts, '__proto__'), true);
    assert.deepStrictEqual(
      Object.getOwnPropertyDescriptor(opts, '__proto__').value,
      { polluted: true },
    );
    assert.strictEqual(opts.polluted, undefined);
    return origCreateSocket.call(this, req, opts, cb);
  });

  agentWithCC.createConnection = common.mustCall((opts) => {
    assertFrozenEmptyProto(opts);
    assert.strictEqual(Object.getPrototypeOf(opts), expectedProto);
    assert.strictEqual(Object.hasOwn(opts, '__proto__'), true);
    assert.deepStrictEqual(
      Object.getOwnPropertyDescriptor(opts, '__proto__').value,
      { polluted: true },
    );
    assert.strictEqual(opts.polluted, undefined);
  });

  const req2 = new http.ClientRequest({ ...trickyOpts, agent: agentWithCC });
  req2.destroy();
  agentWithCC.destroy();

  // No agent, no path -> optsWithoutSignal passed directly to createConnection
  const noPathTrickyOpts = Object.defineProperty(
    { hostname: '127.0.0.1', port: 12345 },
    '__proto__',
    {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    },
  );
  const req3 = new http.ClientRequest({
    ...noPathTrickyOpts,
    createConnection: common.mustCall((opts) => {
      assertFrozenEmptyProto(opts);
      assert.strictEqual(Object.getPrototypeOf(opts), expectedProto);
      assert.strictEqual(Object.hasOwn(opts, '__proto__'), true);
      assert.deepStrictEqual(
        Object.getOwnPropertyDescriptor(opts, '__proto__').value,
        { polluted: true },
      );
      assert.strictEqual(opts.polluted, undefined);
    }),
  });
  req3.destroy();
}

const server = http.createServer(common.mustCall((req, res) => {
  req.resume();
  req.on('end', common.mustCall(() => {
    res.end('ok');
  }));
}, 2));

function makeRequest(options, callback) {
  Object.defineProperty(Object.prototype, 'hostname', {
    __proto__: null,
    configurable: true,
    get: common.mustNotCall('get %Object.prototype%.hostname'),
  });

  let req;
  try {
    req = http.request(options, callback);
  } finally {
    delete Object.prototype.hostname;
  }

  req.on('error', common.mustNotCall());
  req.end();
}

server.listen(0, common.localhostIPv4, common.mustCall(() => {
  const { address, port } = server.address();

  makeRequest(
    {
      host: address,
      port,
      path: '/',
    },
    common.mustCall((res) => {
      assert.strictEqual(res.statusCode, 200);
      res.resume();
      res.on('end', common.mustCall());
    }),
  );

  const nullProtoOptions = { __proto__: null, host: address, port, path: '/' };

  assert.strictEqual(Object.getPrototypeOf(nullProtoOptions), null);

  makeRequest(
    nullProtoOptions,
    common.mustCall((res) => {
      assert.strictEqual(res.statusCode, 200);
      res.resume();
      res.on('end', common.mustCall(() => {
        server.close(common.mustCall());
      }));
    }),
  );
}));
