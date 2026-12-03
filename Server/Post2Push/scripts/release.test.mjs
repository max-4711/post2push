import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { planRelease, publishRelease } from '../../../.github/scripts/release.mjs';

const commit = 'a'.repeat(40);
const otherCommit = 'b'.repeat(40);
const tag = (name, sha = otherCommit) => ({ name, commit: sha });

test('release series starts at zero, increments the maximum patch, and ignores unrelated tags', () => {
    assert.deepEqual(planRelease('2.0.0', [], commit), { version: '2.0.0', tag: 'v2.0.0', previousTag: '' });
    assert.deepEqual(planRelease('2.0.0', [
        tag('v1.9.4'), tag('v2.0.9'), tag('v2.0.2'), tag('v2.0.10-rc.1'), tag('internal')
    ], commit), { version: '2.0.10', tag: 'v2.0.10', previousTag: 'v2.0.9' });
    assert.deepEqual(planRelease('2.1.0', [tag('v2.0.10')], commit),
        { version: '2.1.0', tag: 'v2.1.0', previousTag: 'v2.0.10' });
});

test('retrying a tagged commit reuses its version and original notes baseline', () => {
    assert.deepEqual(planRelease('2.0.0', [tag('v2.0.0'), tag('v2.0.1', commit)], commit),
        { version: '2.0.1', tag: 'v2.0.1', previousTag: 'v2.0.0' });
});

test('invalid versions, overflow, and an older configured series fail explicitly', () => {
    for (const version of ['2.0', '02.0.0', '2.0.0-beta', '9007199254740992.0.0']) {
        assert.throws(() => planRelease(version, [], commit), /version/i);
    }
    assert.throws(() => planRelease('2.0.0', [tag('v2.0.9007199254740991')], commit), /too large/);
    assert.throws(() => planRelease('2.0.0', [tag('v2.1.0')], commit), /older/);
    assert.throws(() => planRelease('2.0.0', [tag('v2.0.0', commit), tag('v2.0.1')], commit), /older/);
});

test('CLI plans from Git tags and refuses a stale version before publication', t => {
    const directory = mkdtempSync(join(tmpdir(), 'post2push-release-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    mkdirSync(join(directory, 'Server/Post2Push'), { recursive: true });
    writeFileSync(join(directory, 'Server/Post2Push/package.json'), '{"version":"2.0.0"}');
    const git = (...args) => execFileSync('git', args, { cwd: directory });
    git('init', '--quiet');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'First');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'tag', '-a', 'v2.0.0', '-m', 'Initial', '--', 'HEAD');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Next');
    const script = fileURLToPath(new URL('../../../.github/scripts/release.mjs', import.meta.url));
    const output = join(directory, 'output');
    const run = (command, version) => spawnSync(process.execPath, [script, command], {
        cwd: directory, encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: output, RELEASE_VERSION: version ?? '' }
    });
    assert.equal(run('plan').status, 0);
    assert.match(readFileSync(output, 'utf8'), /version=2\.0\.1\ntag=v2\.0\.1\nprevious-tag=v2\.0\.0/);
    assert.equal(run('verify', '2.0.1').status, 0);
    assert.match(run('publish', '2.0.0').stderr, /release plan has changed/);
    git('tag', 'v2.0.1');
    assert.equal(run('verify', '2.0.1').status, 0);
});

function mockApi(responses) {
    const calls = [];
    return {
        calls,
        request: async (url, options) => {
            calls.push({ url, ...options, body: options.body ? JSON.parse(options.body) : undefined });
            const [status, body] = responses.shift();
            return { status, ok: status >= 200 && status < 300, json: async () => body };
        }
    };
}

test('publishing generates notes from the prior tag and creates a public release', async () => {
    const api = mockApi([[404], [200, { body: 'Changes' }], [201, {}]]);
    await publishRelease({ tag: 'v2.0.1', previousTag: 'v2.0.0' }, 'owner/repo', commit, 'token', api.request);
    assert.equal(api.calls[1].body.previous_tag_name, 'v2.0.0');
    assert.equal(api.calls[2].method, 'POST');
    assert.equal(api.calls[2].body.body, 'Changes');
    assert.equal(api.calls[2].body.draft, false);
    assert.equal(api.calls[2].body.target_commitish, commit);
});

test('a first release omits the notes baseline; a published release is not rewritten on retry', async () => {
    const first = mockApi([[404], [200, { body: 'Initial release' }], [201, {}]]);
    await publishRelease({ tag: 'v2.0.0', previousTag: '' }, 'owner/repo', commit, 'token', first.request);
    assert(!('previous_tag_name' in first.calls[1].body));
    const retry = mockApi([[200, { draft: false }]]);
    await publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', retry.request);
    assert.equal(retry.calls.length, 1);
});

test('GitHub errors do not masquerade as a missing release', async () => {
    const api = mockApi([[403]]);
    await assert.rejects(publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', api.request), /HTTP 403/);
    assert.equal(api.calls.length, 1);
});

test('a draft release can be published on retry and note-generation failures stop publication', async () => {
    const draft = mockApi([[200, { draft: true, id: 42 }], [200, { body: 'Changes' }], [200, {}]]);
    await publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', draft.request);
    assert.equal(draft.calls[2].method, 'PATCH');
    assert(draft.calls[2].url.endsWith('/releases/42'));
    const failed = mockApi([[404], [500]]);
    await assert.rejects(publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', failed.request), /HTTP 500/);
    assert.equal(failed.calls.length, 2);
});
