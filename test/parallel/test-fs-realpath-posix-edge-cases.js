'use strict';

const common = require('../common');

if (common.isWindows) {
  common.skip('This test covers POSIX realpathSync behavior.');
}

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const tmpdir = require('../common/tmpdir');

tmpdir.refresh();
const root = fs.realpathSync(tmpdir.path);

// 1. Preserve input case on case-insensitive POSIX file systems (such as macOS
// APFS), matching the documented `fs.realpath()` exception to `realpath(3)`.
{
  const mixedDir = path.join(root, 'CaseCheckDir');
  fs.mkdirSync(mixedDir);
  const lowerVariant = path.join(root, 'casecheckdir');
  if (fs.existsSync(lowerVariant) &&
      fs.realpathSync.native(lowerVariant) === mixedDir) {
    assert.strictEqual(fs.realpathSync(lowerVariant), lowerVariant);
  }
}

// 2. Support more symbolic link hops than OS MAXSYMLINKS (32 on macOS, 40 on
// Linux) when intermediate links collapse along the path.
if (common.canCreateSymLink()) {
  const cycles = path.join(root, 'cycles55');
  const folder = path.join(cycles, 'folder');
  fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(cycles, path.join(folder, 'cycles'));
  const deepChain = cycles + '/folder/cycles'.repeat(55);
  assert.strictEqual(fs.realpathSync(deepChain), cycles);
}

// 3. Support input paths longer than PATH_MAX (4096 bytes) when `..` segments
// keep each lookup prefix within kernel limits, including POSIX directory
// names ending in a literal backslash.
{
  const targetFile = path.join(root, 'long-target.txt');
  const subDir = path.join(root, 'long-sub');
  fs.writeFileSync(targetFile, 'ok');
  fs.mkdirSync(subDir);
  const longInput = root + '/long-sub/..'.repeat(400) + '/long-target.txt';
  assert.ok(longInput.length > 4800);
  assert.strictEqual(fs.realpathSync(longInput), targetFile);

  const backslashDir = path.join(root, 'dir-with-backslash\\');
  const backslashSub = path.join(backslashDir, 'sub');
  const backslashFile = path.join(backslashDir, 'file.txt');
  fs.mkdirSync(backslashSub, { recursive: true });
  fs.writeFileSync(backslashFile, 'ok');
  const dotDotThroughBackslash = `${backslashSub}/../file.txt`;
  assert.strictEqual(fs.realpathSync(dotDotThroughBackslash), backslashFile);
  fs.realpath(
    dotDotThroughBackslash,
    common.mustSucceed((resolved) => {
      assert.strictEqual(resolved, backslashFile);
    }),
  );
}

// 4. Do not abort when `process.cwd` is mocked to return an empty or relative
// path; fall back cleanly to the JavaScript walker.
{
  const originalCwd = process.cwd;
  try {
    process.cwd = () => '';
    assert.strictEqual(typeof fs.realpathSync('.'), 'string');
  } finally {
    process.cwd = originalCwd;
  }
}

// 5. Preserve exact `err.code`, `err.syscall`, and `err.path` across missing
// directories, broken symbolic links, non-directory link targets, and `/..`.
{
  const aboveRootMissing = '/__node_test_nonexistent_above_root__';
  assert.throws(
    () => fs.realpathSync(`/..${aboveRootMissing}`),
    {
      code: 'ENOENT',
      syscall: 'lstat',
      path: aboveRootMissing,
    },
  );
  fs.realpath(
    `/..${aboveRootMissing}`,
    common.mustCall((err) => {
      assert.strictEqual(err.code, 'ENOENT');
      assert.strictEqual(err.syscall, 'lstat');
      assert.strictEqual(err.path, aboveRootMissing);
    }),
  );
}

if (common.canCreateSymLink()) {
  const realDir = path.join(root, 'real-dir');
  const regFile = path.join(root, 'reg-file.txt');
  const otherFile = path.join(root, 'other-file.txt');
  fs.mkdirSync(realDir);
  fs.writeFileSync(regFile, 'x');
  fs.writeFileSync(otherFile, 'y');

  const missingMid = path.join(root, 'no-such-dir');
  assert.throws(
    () => fs.realpathSync(path.join(missingMid, 'a', 'b')),
    {
      code: 'ENOENT',
      syscall: 'lstat',
      path: missingMid,
    },
  );

  const linkToMissingInDir = path.join(root, 'link-to-missing');
  fs.symlinkSync('real-dir/missing', linkToMissingInDir);
  assert.throws(
    () => fs.realpathSync(linkToMissingInDir),
    {
      code: 'ENOENT',
      syscall: 'stat',
      path: linkToMissingInDir,
    },
  );

  const validLink = path.join(root, 'valid-link');
  fs.symlinkSync('real-dir', validLink);
  assert.throws(
    () => fs.realpathSync(path.join(validLink, 'missing')),
    {
      code: 'ENOENT',
      syscall: 'lstat',
      path: path.join(realDir, 'missing'),
    },
  );

  const brokenChild = path.join(realDir, 'broken-child');
  fs.symlinkSync('nowhere', brokenChild);
  assert.throws(
    () => fs.realpathSync(path.join(validLink, 'broken-child')),
    {
      code: 'ENOENT',
      syscall: 'stat',
      path: brokenChild,
    },
  );

  // Malformed symbolic link targets that traverse a regular file with `/`,
  // `/.`, or `/..` must fail with `ENOTDIR` from `stat`.
  for (const [name, target] of [
    ['link-file-slash', 'reg-file.txt/'],
    ['link-file-dot', 'reg-file.txt/.'],
    ['link-file-dotdot', 'reg-file.txt/..'],
    ['link-file-sibling', 'reg-file.txt/../other-file.txt'],
  ]) {
    const linkPath = path.join(root, name);
    fs.symlinkSync(target, linkPath);
    assert.throws(
      () => fs.realpathSync(linkPath),
      {
        code: 'ENOTDIR',
        syscall: 'stat',
        path: linkPath,
      },
    );
  }
}

// 6. Resolve `/proc/self/fd/0` on Linux for pipes and sockets, while rejecting
// a symbolic link that traverses `/proc/self/fd/0/foo` as a directory.
if (common.isLinux) {
  const pipeChild = spawnSync(
    '/bin/sh',
    [
      '-c',
      'printf x | "$1" -e ' +
        '\'process.stdout.write(fs.realpathSync("/proc/self/fd/0"))\'',
      'sh',
      process.execPath,
    ],
    { encoding: 'utf8' },
  );
  assert.strictEqual(pipeChild.status, 0, pipeChild.stderr);
  assert.match(pipeChild.stdout, /^\/proc\/\d+\/fd\/pipe:\[\d+\]$/);

  const sockChild = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(fs.realpathSync("/proc/self/fd/0"))'],
    { input: 'x', encoding: 'utf8' },
  );
  assert.strictEqual(sockChild.status, 0, sockChild.stderr);
  assert.match(sockChild.stdout, /^\/proc\/\d+\/fd\/socket:\[\d+\]$/);

  if (common.canCreateSymLink()) {
    const badStdinChildLink = path.join(root, 'bad-stdin-child');
    fs.symlinkSync('/proc/self/fd/0/foo', badStdinChildLink);
    const errChild = spawnSync(
      process.execPath,
      [
        '-e',
        `const assert = require('node:assert');
         const fs = require('node:fs');
         assert.throws(
           () => fs.realpathSync(process.argv[1]),
           { code: 'ENOTDIR', syscall: 'stat', path: process.argv[1] },
         );`,
        badStdinChildLink,
      ],
      { input: 'x', encoding: 'utf8' },
    );
    assert.strictEqual(errChild.status, 0, errChild.stderr);
  }
}
