import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseVersion(value) {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
    if (!match) throw new Error(`Invalid stable version: ${value}`);
    const numbers = match.slice(1).map(Number);
    if (!numbers.every(Number.isSafeInteger)) throw new Error(`Version is too large: ${value}`);
    return numbers;
}

function compareVersions(left, right) {
    for (let index = 0; index < 3; index++) {
        const difference = left[index] - right[index];
        if (difference) return difference;
    }
    return 0;
}

export function planRelease(packageVersion, tags, commit) {
    const configured = parseVersion(packageVersion);
    const releases = tags.filter(({ name }) => /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(name))
        .map(tag => ({ ...tag, version: parseVersion(tag.name.slice(1)) }))
        .sort((left, right) => compareVersions(right.version, left.version));
    const series = releases.filter(({ version }) => version[0] === configured[0] && version[1] === configured[1]);
    const existing = series.find(tag => tag.commit === commit);
    const patch = existing ? existing.version[2] : (series[0]?.version[2] ?? -1) + 1;
    const version = `${configured[0]}.${configured[1]}.${patch}`;
    const target = parseVersion(version);
    if (releases[0] && compareVersions(target, releases[0].version) < 0) {
        throw new Error('The configured release series or retried commit is older than the latest release.');
    }
    const previous = releases.find(tag => compareVersions(tag.version, target) < 0);
    return { version, tag: `v${version}`, previousTag: previous?.name ?? '' };
}

export async function publishRelease(plan, repository, commit, token, request = fetch) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !/^[a-f0-9]{40}$/.test(commit) || !token) {
        throw new Error('Missing or invalid GitHub repository, commit, or token.');
    }
    const api = async (path, method = 'GET', body, allowMissing = false) => {
        const response = await request(`https://api.github.com/repos/${repository}/${path}`, {
            method,
            signal: AbortSignal.timeout(30_000),
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'Content-Type': 'application/json'
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        if (allowMissing && response.status === 404) return undefined;
        if (!response.ok) throw new Error(`GitHub ${method} ${path} failed (HTTP ${response.status}).`);
        return response.json();
    };
    const path = `releases/tags/${plan.tag}`;
    const existing = await api(path, 'GET', undefined, true);
    if (existing && !existing.draft) return;
    const notes = await api('releases/generate-notes', 'POST', {
        tag_name: plan.tag,
        target_commitish: commit,
        ...(plan.previousTag ? { previous_tag_name: plan.previousTag } : {})
    });
    const body = {
        tag_name: plan.tag,
        target_commitish: commit,
        name: plan.tag,
        body: notes.body,
        draft: false,
        prerelease: false,
        make_latest: 'true'
    };
    await api(existing ? `releases/${existing.id}` : 'releases', existing ? 'PATCH' : 'POST', body);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const commit = git('rev-parse', 'HEAD');
    const tags = git('tag', '--list').split('\n').filter(Boolean).map(name => ({
        name, commit: git('rev-list', '-n', '1', name)
    }));
    const { version } = JSON.parse(readFileSync('Server/Post2Push/package.json', 'utf8'));
    const plan = planRelease(version, tags, commit);
    const command = process.argv[2];
    if ((command === 'verify' || command === 'publish') && plan.version !== process.env.RELEASE_VERSION) {
        throw new Error('The release plan has changed; start a new workflow run instead of retrying this run.');
    }
    if (command === 'publish') {
        await publishRelease(plan, process.env.GITHUB_REPOSITORY, commit, process.env.GH_TOKEN);
    } else if (command === 'plan' && process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT,
            `version=${plan.version}\ntag=${plan.tag}\nprevious-tag=${plan.previousTag}\n`);
    } else if (command !== 'verify') {
        throw new Error('Usage: release.mjs plan (with GITHUB_OUTPUT), verify or publish (with RELEASE_VERSION and GH_TOKEN).');
    }
}
