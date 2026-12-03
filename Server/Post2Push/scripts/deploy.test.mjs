import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const deployScript = fileURLToPath(new URL('../../../.github/scripts/deploy.sh', import.meta.url));

function fixture(t) {
    const directory = mkdtempSync(join(tmpdir(), 'post2push-deploy-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const remote = join(directory, 'remote');
    const bin = join(directory, 'bin');
    const payload = join(directory, 'payload');
    for (const path of [remote, bin, payload]) mkdirSync(path);
    writeFileSync(join(payload, 'app.js'), 'new application');
    execFileSync('zip', ['-q', join(directory, 'deploy.zip'), 'app.js'], { cwd: payload });
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(directory, 'key')]);
    const mock = `#!${process.execPath}
import { appendFileSync, copyFileSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
const name = basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(process.env.MOCK_LOG, JSON.stringify({name, args}) + '\\n');
if (process.env.MOCK_FAIL === name) process.exit(27);
if (name === 'scp') copyFileSync(args.at(-2), join(process.env.MOCK_REMOTE, 'deploy.zip'));
if (name === 'ssh' && args.at(-1).startsWith('bash -s')) {
    const result = spawnSync('bash', ['-s', '--', process.env.MOCK_REMOTE], {
        input: readFileSync(0), stdio: ['pipe', 'inherit', 'inherit']
    });
    process.exit(result.status ?? 1);
}
`;
    for (const name of ['ssh', 'scp']) writeFileSync(join(bin, name), mock, { mode: 0o755 });
    const environment = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        DEPLOY_HOST: 'host.example.com',
        DEPLOY_USER: 'testuser',
        DEPLOY_PORT: '2222',
        DEPLOY_PATH: '/home/testuser/application',
        DEPLOY_SSH_KEY: readFileSync(join(directory, 'key'), 'utf8'),
        MOCK_REMOTE: remote,
        MOCK_LOG: join(directory, 'calls.log')
    };
    return {
        directory, remote, environment,
        run: (overrides = {}) => spawnSync('bash', [deployScript, join(directory, 'deploy.zip')], {
            env: { ...environment, ...overrides }, encoding: 'utf8'
        })
    };
}

test('SSH deployment extracts the ZIP, preserves hosting files and requests a Passenger restart', t => {
    const { directory, remote, run } = fixture(t);
    writeFileSync(join(remote, '.htaccess'), 'hosting configuration');
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(remote, 'app.js'), 'utf8'), 'new application');
    assert.equal(readFileSync(join(remote, '.htaccess'), 'utf8'), 'hosting configuration');
    assert.equal(readFileSync(join(remote, 'config/.htaccess'), 'utf8'), 'Require all denied\n');
    assert.equal(readFileSync(join(remote, 'management/.htaccess'), 'utf8'), 'Require all denied\n');
    assert(existsSync(join(remote, 'tmp/restart.txt')));
    assert(!existsSync(join(remote, 'deploy.zip')));
    const calls = readFileSync(join(directory, 'calls.log'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.map(call => call.name), ['ssh', 'scp', 'ssh']);
    for (const { args } of calls) {
        assert(args.includes('StrictHostKeyChecking=no'));
        assert(args.includes('UserKnownHostsFile=/dev/null'));
        assert(args.includes('GlobalKnownHostsFile=/dev/null'));
        assert(args.includes('BatchMode=yes'));
        assert(args.includes('2222'));
        const keyPath = args[args.indexOf('-i') + 1];
        assert(!existsSync(keyPath), 'Temporary SSH credentials must be removed.');
    }
});

test('invalid deployment settings fail before network access', t => {
    const { directory, run } = fixture(t);
    for (const overrides of [
        { DEPLOY_HOST: '-oProxyCommand=bad' },
        { DEPLOY_USER: 'user;bad' },
        { DEPLOY_PATH: '/home/testuser/application/../other' },
        { DEPLOY_PATH: '/home/testuser/' },
        { DEPLOY_PATH: '/home/testuser/application/' },
        { DEPLOY_PORT: '65536' }
    ]) {
        assert.notEqual(run(overrides).status, 0, JSON.stringify(overrides));
    }
    assert(!existsSync(join(directory, 'calls.log')));
});

test('an upload failure stops extraction and restart', t => {
    const { remote, run } = fixture(t);
    assert.equal(run({ MOCK_FAIL: 'scp' }).status, 27);
    assert(!existsSync(join(remote, 'app.js')));
    assert(!existsSync(join(remote, 'tmp/restart.txt')));
});
