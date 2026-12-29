import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'install.sh');
const VERSION = '9.8.7';
const RELEASE = 'https://github.com/someone/fork/releases/download/cli-stable';

async function writeProgram(path, body) {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

/**
 * A computer with nothing installed: its own home, a `uname` that says which computer it is, and a `curl` that
 * serves one published release. The packaged program is a stand-in that writes down how it was called.
 */
async function createComputer(t, { system = 'Linux', machine = 'x86_64', archiveBytesMatchChecksum = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'install-sh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [home, bin, site] = ['home', 'bin', 'site'].map((name) => join(root, name));
  const target = `${system === 'Darwin' ? 'darwin' : 'linux'}-${machine === 'x86_64' ? 'x64' : 'arm64'}`;
  const packageName = `happier-v${VERSION}-${target}`;
  await Promise.all([home, bin, join(site, packageName)].map((path) => mkdir(path, { recursive: true })));

  await writeProgram(join(site, packageName, 'piggercode'), `if [ "$1" != --version ]; then echo "$@" >>"${root}/calls"; fi`);
  const packed = spawnSync('tar', ['-czf', `${packageName}.tar.gz`, packageName], { cwd: site });
  assert.equal(packed.status, 0);
  const archive = await readFile(join(site, `${packageName}.tar.gz`));
  const checksum = createHash('sha256').update(archiveBytesMatchChecksum ? archive : 'other bytes').digest('hex');
  await writeFile(join(site, `checksums-happier-v${VERSION}.txt`), `${checksum}  ${packageName}.tar.gz\n`);
  await writeFile(join(site, 'cli-stable'), JSON.stringify({
    tag_name: 'cli-stable',
    assets: [`checksums-happier-v${VERSION}.txt`, `${packageName}.tar.gz`].map((name) => ({ name, browser_download_url: `${RELEASE}/${name}` })),
  }, null, 2));

  // curl [options] [-o file] url: the last argument is the address, its last part the file served.
  // `-K -` reads options from standard input.
  await writeProgram(join(bin, 'curl'), `
for last; do :; done
echo "asked $@" >>"${root}/requests"
out=/dev/stdout
while [ $# -gt 1 ]; do
  if [ "$1" = -o ]; then out=$2; shift; fi
  if [ "$1" = -K ]; then sed "s|$|  for $last|" >>"${root}/options"; shift; fi
  shift
done
cat "${site}/\${1##*/}" >"$out"`);
  await writeProgram(join(bin, 'uname'), `if [ "$1" = -s ]; then echo ${system}; else echo ${machine}; fi`);

  const read = (path) => (existsSync(path) ? readFile(path, 'utf8') : Promise.resolve(''));
  return {
    home,
    install: (env = {}) => {
      const result = spawnSync('sh', [installer], {
        encoding: 'utf8',
        env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: '/bin/bash', PIGGERCODE_GITHUB_REPO: 'someone/fork', ...env },
      });
      return { status: result.status, output: `${result.stdout}${result.stderr}` };
    },
    calls: () => read(join(root, 'calls')),
    requests: () => read(join(root, 'requests')),
    curlOptions: () => read(join(root, 'options')),
    profile: (name) => read(join(home, name)),
  };
}

test('installs the latest package and puts the command on the PATH once', { skip: process.platform === 'win32' }, async (t) => {
  const computer = await createComputer(t);
  for (const attempt of ['first install', 'update']) {
    const { status, output } = computer.install();
    assert.equal(status, 0, `${attempt}: ${output}`);
    assert.match(output, /piggercode setup/);
  }
  const calls = (await computer.calls()).trim().split('\n');
  assert.equal(calls.length, 2);
  assert.match(calls[0], new RegExp(`^self __install-payload --component happier-cli --payload-root \\S+ --version ${VERSION} --channel stable$`));
  for (const name of ['.bashrc', '.profile']) {
    assert.equal((await computer.profile(name)).trim(), `export PATH="${computer.home}/.piggercode/bin:$PATH"`, name);
  }
});

test('puts the command on the PATH where the login shell is not known, as in a container', { skip: process.platform === 'win32' }, async (t) => {
  const computer = await createComputer(t);
  const { status, output } = computer.install({ SHELL: undefined });
  assert.equal(status, 0, output);
  assert.match(output, /piggercode setup/);
  assert.match(await computer.profile('.profile'), /\.piggercode\/bin/);
});

test('leaves the shell profiles alone when asked to', { skip: process.platform === 'win32' }, async (t) => {
  const computer = await createComputer(t);
  const { status, output } = computer.install({ PIGGERCODE_NO_PATH_UPDATE: '1' });
  assert.equal(status, 0, output);
  assert.equal(await computer.profile('.bashrc') + await computer.profile('.profile'), '');
});

test('stops before running a package whose checksum does not match', { skip: process.platform === 'win32' }, async (t) => {
  const computer = await createComputer(t, { archiveBytesMatchChecksum: false });
  const { status, output } = computer.install();
  assert.notEqual(status, 0);
  assert.match(output, /checksum/);
  assert.equal(await computer.calls(), '');
  assert.equal(await computer.profile('.bashrc'), '');
});

for (const computerKind of [{ system: 'FreeBSD', machine: 'amd64' }, { system: 'Linux', machine: 'aarch64' }]) {
  test(`downloads nothing on ${computerKind.system} ${computerKind.machine}, which has no package`, { skip: process.platform === 'win32' }, async (t) => {
    const computer = await createComputer(t, computerKind);
    const { status } = computer.install();
    assert.notEqual(status, 0);
    assert.equal(await computer.requests(), '');
  });
}

test('asks GitHub with a token when there is one, where other users of the computer cannot read it', { skip: process.platform === 'win32' }, async (t) => {
  const computer = await createComputer(t);
  const { status, output } = computer.install({ GITHUB_TOKEN: 'made-up-token' });
  assert.equal(status, 0, output);
  assert.equal(
    (await computer.curlOptions()).trim(),
    'header = "Authorization: Bearer made-up-token"  for https://api.github.com/repos/someone/fork/releases/tags/cli-stable',
  );
  assert.doesNotMatch(await computer.requests(), /made-up-token/);
});
