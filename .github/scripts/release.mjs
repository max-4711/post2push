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

async function listPages(api, path, select = value => value) {
    const items = [];
    for (let page = 1; ; page++) {
        const result = select(await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`));
        if (!Array.isArray(result)) throw new Error(`Invalid GitHub list response for ${path}.`);
        items.push(...result);
        if (result.length < 100) return items;
    }
}

export async function generateReleaseNotes(plan, repository, commit, api) {
    const associatedPulls = sha => listPages(api, `commits/${sha}/pulls`);
    const masterSnapshot = async ref => {
        const sha = /^[a-f0-9]{40}$/.test(ref) ? ref : (await api(`commits/${ref}`)).sha;
        if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) {
            throw new Error(`Invalid GitHub commit for ${ref}.`);
        }
        const pulls = await associatedPulls(sha);
        const promotion = pulls.find(pull => pull.merged_at && pull.merge_commit_sha === sha &&
            pull.base.ref === 'release' && pull.head.ref === 'master' &&
            pull.head.repo?.full_name === repository);
        const snapshot = promotion ? promotion.head.sha : sha;
        if (typeof snapshot !== 'string' || !/^[a-f0-9]{40}$/.test(snapshot)) {
            throw new Error(`Invalid GitHub master snapshot for ${ref}.`);
        }
        return snapshot;
    };
    const head = await masterSnapshot(commit);
    const base = plan.previousTag ? await masterSnapshot(plan.previousTag) : undefined;
    const commits = base
        ? await listPages(api, `compare/${base}...${head}`, comparison => {
            if (!['ahead', 'identical'].includes(comparison.status)) {
                throw new Error('The promoted master snapshot is not descended from the previous release.');
            }
            return comparison.commits;
        })
        : await listPages(api, `commits?sha=${head}`);
    const pulls = new Map();
    const directCommits = [];
    for (const entry of commits) {
        const merged = (await associatedPulls(entry.sha)).filter(pull =>
            pull.merged_at && pull.base.ref === 'master' && pull.base.repo.full_name === repository);
        for (const pull of merged) pulls.set(pull.number, pull);
        if (merged.length === 0) directCommits.push(entry);
    }
    const singleLine = text => text.split(/\r?\n/)[0];
    const lines = ['## What\'s Changed', ''];
    for (const pull of [...pulls.values()].sort((left, right) => left.number - right.number)) {
        lines.push(`* ${singleLine(pull.title)} by @${pull.user.login} in https://github.com/${repository}/pull/${pull.number}`);
    }
    if (directCommits.length) {
        lines.push('', '### Other commits', '');
        for (const entry of directCommits) {
            lines.push(`* ${singleLine(entry.commit.message)} (${entry.sha.slice(0, 7)})`);
        }
    }
    if (!pulls.size && !directCommits.length) lines.push('No new changes on master.');
    if (plan.previousTag) {
        lines.push('', `**Full Changelog**: https://github.com/${repository}/compare/${plan.previousTag}...${plan.tag}`);
    }
    return lines.join('\n');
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
    const notes = await generateReleaseNotes(plan, repository, commit, api);
    const body = {
        tag_name: plan.tag,
        target_commitish: commit,
        name: plan.tag,
        body: notes,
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
