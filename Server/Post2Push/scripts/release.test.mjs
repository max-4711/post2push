import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { generateReleaseNotes, planRelease, publishRelease } from '../../../.github/scripts/release.mjs';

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

const changedCommit = {
    sha: 'c'.repeat(40),
    commit: { message: 'Fix push delivery\n\nDetails' }
};
const mergedPull = {
    number: 12, title: 'Fix push delivery', user: { login: 'contributor' },
    merged_at: '2026-12-01T12:00:00Z',
    base: { ref: 'master', repo: { full_name: 'owner/repo' } }
};

function notesResponses(previous = true) {
    return [
        [200, []],
        ...(previous ? [
            [200, { sha: otherCommit }], [200, []],
            [200, { status: 'ahead', commits: [changedCommit] }]
        ] : [[200, [changedCommit]]]),
        [200, [mergedPull]]
    ];
}

test('publishing generates notes from the prior tag and creates a public release', async () => {
    const api = mockApi([[404], ...notesResponses(), [201, {}]]);
    await publishRelease({ tag: 'v2.0.1', previousTag: 'v2.0.0' }, 'owner/repo', commit, 'token', api.request);
    assert(api.calls[2].url.endsWith('/commits/v2.0.0'));
    assert(api.calls[4].url.includes(`/compare/${otherCommit}...${commit}`));
    const publication = api.calls.at(-1);
    assert.equal(publication.method, 'POST');
    assert.match(publication.body.body, /Fix push delivery by @contributor in https:\/\/github.com\/owner\/repo\/pull\/12/);
    assert.match(publication.body.body, /compare\/v2.0.0\.\.\.v2.0.1/);
    assert.equal(publication.body.draft, false);
    assert.equal(publication.body.target_commitish, commit);
});

test('a first release omits the notes baseline; a published release is not rewritten on retry', async () => {
    const first = mockApi([[404], ...notesResponses(false), [201, {}]]);
    await publishRelease({ tag: 'v2.0.0', previousTag: '' }, 'owner/repo', commit, 'token', first.request);
    assert(first.calls[2].url.includes(`/commits?sha=${commit}&per_page=100&page=1`));
    assert.doesNotMatch(first.calls.at(-1).body.body, /Full Changelog/);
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
    const draft = mockApi([[200, { draft: true, id: 42 }], ...notesResponses(false), [200, {}]]);
    await publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', draft.request);
    assert.equal(draft.calls.at(-1).method, 'PATCH');
    assert(draft.calls.at(-1).url.endsWith('/releases/42'));
    const failed = mockApi([[404], [500]]);
    await assert.rejects(publishRelease({ tag: 'v2.0.0' }, 'owner/repo', commit, 'token', failed.request), /HTTP 500/);
    assert.equal(failed.calls.length, 2);
});

test('notes compare recorded promotion snapshots, exclude promotions, and deduplicate master PRs', async () => {
    const currentMaster = 'd'.repeat(40);
    const previousMaster = 'e'.repeat(40);
    const promotion = (sha, head) => ({
        ...mergedPull, number: 99, title: 'Promote master to release',
        merge_commit_sha: sha,
        base: { ref: 'release', repo: { full_name: 'owner/repo' } },
        head: { ref: 'master', sha: head, repo: { full_name: 'owner/repo' } }
    });
    const currentPromotion = promotion(commit, currentMaster);
    const paths = [];
    const notes = await generateReleaseNotes({ tag: 'v2.0.1', previousTag: 'v2.0.0' },
        'owner/repo', commit, async path => {
            paths.push(path);
            if (path === 'commits/v2.0.0') return { sha: otherCommit };
            if (path.startsWith(`commits/${commit}/pulls?`)) return [currentPromotion];
            if (path.startsWith(`commits/${otherCommit}/pulls?`)) return [promotion(otherCommit, previousMaster)];
            if (path.startsWith(`compare/${previousMaster}...${currentMaster}?`)) {
                return { status: 'ahead', commits: [changedCommit, { ...changedCommit, sha: 'f'.repeat(40) }] };
            }
            if (path.startsWith('commits/')) return [
                currentPromotion, mergedPull, { ...mergedPull, number: 13, merged_at: null },
                { ...mergedPull, number: 14, base: { ref: 'master', repo: { full_name: 'another/repo' } } }
            ];
            assert.fail(`Unexpected API path: ${path}`);
        });
    assert.equal(notes.match(/\/pull\/12/g).length, 1);
    assert.doesNotMatch(notes, /Promote|\/pull\/(99|13|14)|Other commits/);
    assert(paths.some(path => path.startsWith(`compare/${previousMaster}...${currentMaster}?`)));
    assert(paths.every(path => !path.includes('sha=master')));
});

test('notes paginate commit ranges and commit-associated PRs and keep direct changes', async () => {
    const paths = [];
    const pageCommits = [
        changedCommit,
        ...Array.from({ length: 99 }, (_, index) => ({
            ...changedCommit, sha: (index + 1).toString(16).padStart(40, '0')
        }))
    ];
    const notes = await generateReleaseNotes({ tag: 'v2.0.1', previousTag: 'v2.0.0' },
        'owner/repo', commit, async path => {
            paths.push(path);
            if (path === 'commits/v2.0.0') return { sha: otherCommit };
            if (path.startsWith(`commits/${commit}/pulls?`) ||
                path.startsWith(`commits/${otherCommit}/pulls?`)) return [];
            if (path.startsWith('compare/')) {
                return {
                    status: 'ahead',
                    commits: path.endsWith('page=1')
                        ? pageCommits
                        : [{ sha: 'f'.repeat(40), commit: { message: 'Direct maintenance\n\nDetails' } }]
                };
            }
            if (path.startsWith(`commits/${changedCommit.sha}/pulls?`)) {
                return path.endsWith('page=1')
                    ? Array.from({ length: 100 }, () => ({ ...mergedPull, merged_at: null }))
                    : [mergedPull];
            }
            if (path.startsWith(`commits/${'f'.repeat(40)}/pulls?`)) return [];
            if (path.startsWith('commits/')) return [mergedPull];
            assert.fail(`Unexpected API path: ${path}`);
        });
    assert(paths.some(path => path.startsWith('compare/') && path.endsWith('page=2')));
    assert(paths.some(path => path.startsWith(`commits/${changedCommit.sha}/pulls?`) && path.endsWith('page=2')));
    assert.equal(notes.match(/\/pull\/12/g).length, 1);
    assert.match(notes, /### Other commits\n\n\* Direct maintenance \(fffffff\)/);
    assert.doesNotMatch(notes, /Details/);
});

test('promoting the same master snapshot again produces no repeated changes', async () => {
    const notes = await generateReleaseNotes({ tag: 'v2.0.1', previousTag: 'v2.0.0' },
        'owner/repo', commit, async path => {
            if (path === 'commits/v2.0.0') return { sha: commit };
            if (path.startsWith('commits/')) return [];
            assert(path.startsWith(`compare/${commit}...${commit}?`));
            return { status: 'identical', commits: [] };
        });
    assert.match(notes, /No new changes on master/);
    assert.match(notes, /compare\/v2.0.0\.\.\.v2.0.1/);
});

test('diverged history and malformed API responses stop publication', async () => {
    for (const comparison of [{ status: 'diverged', commits: [] }, { status: 'ahead', commits: null }]) {
        const api = mockApi([
            [404], [200, []], [200, { sha: otherCommit }], [200, []], [200, comparison]
        ]);
        await assert.rejects(publishRelease({ tag: 'v2.0.1', previousTag: 'v2.0.0' },
            'owner/repo', commit, 'token', api.request), /snapshot|Invalid GitHub/);
        assert.equal(api.calls.length, 5);
    }
});
