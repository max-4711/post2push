import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createApp } from '../dist/application.js';

async function start(t, enabled, respond = () => { throw new Error('Unexpected database access'); }) {
    const calls = [];
    const auth = {
        login: (_req, res) => res.sendStatus(302),
        callback: (_req, res) => res.sendStatus(403),
        requireAdmin: (req, res, next) => req.get('Cookie') === 'test=admin' ? next() : res.sendStatus(401),
        logout: (_req, res) => res.sendStatus(204)
    };
    const server = createApp({
        config: { baseRoute: '/p2p' },
        activity: { management: enabled, logging: false },
        adminAuth: auth, sendPush: async () => {},
        database: { query: async (sql, args) => { calls.push([sql, args]); return respond(sql, args); } }
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/p2p`;
    return { calls, request: (path, method = 'GET', body, admin = false) => fetch(url + path, {
        method, redirect: 'manual', headers: { Cookie: admin ? 'test=admin' : '', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    }) };
}

test('management assets, login, APIs and exporter are absent by default', async t => {
    const { request } = await start(t, false);
    for (const path of ['/manage/', '/manage/login', '/manage/ui.js', '/manage/activity', '/manage/notifications',
        '/manage/channels', '/manage/version', '/public/management/index.html', '/metrics']) assert.equal((await request(path)).status, 404, path);
});

test('management session guards assets, reads and writes without wildcard CORS or caching', async t => {
    const { request, calls } = await start(t, true);
    for (const [path, method] of [['/', 'GET'], ['/ui.js', 'GET'], ['/version', 'GET'], ['/activity', 'GET'], ['/notifications', 'GET'],
        ['/channels', 'GET'], ['/channels/news', 'PATCH'], ['/channels/news', 'DELETE'], ['/channels/news/credentials', 'GET'],
        ['/channels/news/members', 'GET'],
        ['/channels/news/members/id', 'DELETE'], ['/logout', 'POST']]) {
        const response = await request('/manage' + path, method);
        assert.equal(response.status, 401, path);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
    assert.equal((await request('/manage/notifications', 'GET', undefined, true)).status, 404);
    assert.equal((await request('/manage/activity?window=30d', 'GET', undefined, true)).status, 400);
    assert.equal(calls.length, 0);
});

test('PATCH preserves omitted secrets; membership removal is scoped to a channel and never deletes the client', async t => {
    const { calls, request } = await start(t, true, () => ({ affectedRows: 1 }));
    const edit = body => request('/manage/channels/News', 'PATCH', body, true);
    for (const body of [{}, { IconUrl: {} }, { IconUrl: 'file:///tmp/no' }, { SubscriptionSecret: 's'.repeat(41) }, { PushSecret: null }]) {
        assert.equal((await edit(body)).status, 400);
    }
    assert.equal(calls.length, 0);
    assert.equal((await edit({ IconUrl: '' })).status, 204);
    assert.deepEqual(calls.at(-1), ['UPDATE channel SET icon_url = ? WHERE name = ?', [null, 'News']]);
    const id = 'a'.repeat(64);
    assert.equal((await request('/manage/channels/News/members/' + id, 'DELETE', undefined, true)).status, 204);
    assert.deepEqual(calls.at(-1), ['DELETE FROM subscription WHERE channel_name = ? AND SHA2(token, 256) = ?', ['News', id]]);
});

test('channel pagination uses an exclusive cursor, without selecting secrets', async t => {
    const names = Array.from({ length: 51 }, (_, n) => ({ name: `News${100 + n}`, icon: null }));
    const { request, calls } = await start(t, true, (_sql, args) => args[0] === '' ? names : names.slice(-1));
    const first = await (await request('/manage/channels', 'GET', undefined, true)).json();
    assert.equal(first.rows.length, 50);
    assert.equal(first.next, 'News149');
    const last = await (await request(`/manage/channels?after=${first.next}`, 'GET', undefined, true)).json();
    assert.deepEqual(last, { rows: names.slice(-1), next: null });
    assert(calls.every(([sql]) => !sql.includes('secret') && !sql.includes('*')));
});

test('credentials are revealed only for one requested channel', async t => {
    const { request, calls } = await start(t, true, (sql, args) => {
        assert.equal(sql, 'SELECT push_secret AS push, subscription_secret AS subscription FROM channel WHERE name = ?');
        return args[0] === 'News' ? [{ push: 'p'.repeat(50), subscription: null }] : [];
    });
    const found = await request('/manage/channels/News/credentials', 'GET', undefined, true);
    assert.equal(found.status, 200);
    assert.equal(found.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await found.json(), { PushSecret: 'p'.repeat(50), SubscriptionSecret: null });
    assert.equal((await request('/manage/channels/unknown/credentials', 'GET', undefined, true)).status, 404);
    assert.equal(calls.length, 2);
});

test('administrators see the deployed version from package metadata', async t => {
    const { request } = await start(t, true);
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const response = await request('/manage/version', 'GET', undefined, true);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { version });
});

test('dashboard deletion protects the test channel and leaves client records intact', async t => {
    const { request, calls } = await start(t, true, (sql, args) => {
        assert.match(sql, /^DELETE FROM channel WHERE name = \? AND name <> 'TestChannel'$/);
        return { affectedRows: args[0] === 'News' ? 1 : 0 };
    });
    for (const [name, status] of [['TestChannel', 404], ['News', 204], ['unknown', 404]]) {
        assert.equal((await request('/manage/channels/' + name, 'DELETE', undefined, true)).status, status);
    }
    assert.equal(calls.length, 3);
});

test('dashboard renders titles as text, distinguishes zero attempts, and explicitly confirms deletion', async () => {
    const asset = name => readFileSync(new URL('../dist/management/' + name, import.meta.url), 'utf8');
    const dom = new JSDOM(asset('index.html'), { runScripts: 'outside-only', url: 'https://push.example/p2p/manage/' });
    const { window } = dom;
    try {
        const title = '<img src=x onerror=alert(1)>';
        const calls = [];
        window.fetch = async (url, opts) => {
            calls.push([url, opts.method]);
            const body = url === 'channels' ? { rows: [{ name: 'News', icon: null }], next: null }
                : url.endsWith('/credentials') ? { PushSecret: '<b>push</b>', SubscriptionSecret: null }
                : url === 'version' ? { version: '2.0.7' }
                : url.includes('/members') ? { rows: [], next: null }
                : url.startsWith('activity?') ? { pushes: 1, accepted: 0, errors: 0, logging: true }
                : { rows: [{ title, channel: 'News', time: '2026-01-01T00:00:00Z', accepted: 0, errors: 0 }], next: null };
            return Response.json(body);
        };
        window.eval(asset('ui.js'));
        await new Promise(resolve => setImmediate(resolve));
        const el = id => window.document.getElementById(id);
        assert.equal(el('version').textContent, 'Version 2.0.7');
        assert.match(el('summary').textContent, /no delivery attempts/);
        assert(el('logs').textContent.includes(title));
        assert.equal(el('logs').querySelector('img'), null);
        assert(el('credentials').hidden);
        assert(!calls.some(([url]) => url.endsWith('/credentials')));
        el('show-credentials').click();
        await new Promise(resolve => setImmediate(resolve));
        assert(!el('credentials').hidden);
        assert.equal(el('push-secret').textContent, '<b>push</b>');
        assert.match(el('subscription-secret').textContent, /anyone may subscribe/);
        el('hide-credentials').click();
        await new Promise(resolve => setImmediate(resolve));
        assert(el('credentials').hidden);
        assert.equal(el('push-secret').textContent, '');
        window.prompt = () => 'different';
        el('delete-channel').click();
        await new Promise(resolve => setImmediate(resolve));
        assert(!calls.some(([, method]) => method === 'DELETE'));
    } finally { window.close(); }
});

test('dashboard chart uses aggregate outcomes without title logging and clears stale data on failure', async () => {
    const asset = name => readFileSync(new URL('../dist/management/' + name, import.meta.url), 'utf8');
    const dom = new JSDOM(asset('index.html'), { runScripts: 'outside-only', url: 'https://push.example/p2p/manage/' });
    const { window } = dom;
    try {
        let outcomes = { pushes: 2, accepted: 3, errors: 1, logging: false };
        let fail = false;
        const calls = [];
        window.fetch = async url => {
            calls.push(url);
            if (url.startsWith('activity?')) {
                if (fail) throw new window.Error('Cannot load activity.');
                return Response.json(outcomes);
            }
            return Response.json({ rows: [], next: null });
        };
        const el = id => window.document.getElementById(id);
        const settled = () => new Promise(resolve => setImmediate(resolve));
        window.eval(asset('ui.js'));
        await settled();
        assert.equal(el('push-count').textContent, '2');
        assert.equal(el('accepted-count').textContent, '3');
        assert.equal(el('error-count').textContent, '1');
        assert.equal(el('acceptance-rate').textContent, '75.0%');
        assert.equal(el('accepted-bar').style.width, '75%');
        assert.equal(el('errors-bar').style.width, '25%');
        assert.match(el('outcomes').getAttribute('aria-label'), /3 accepted.*1 errors/);
        assert(!calls.some(url => url.startsWith('notifications')));
        assert.match(el('channel-state').textContent, /No channels/);
        for (const [accepted, errors, acceptedWidth, errorWidth, rate] of [
            [0, 4, '0%', '100%', '0.0%'],
            [4, 0, '100%', '0%', '100.0%'],
            [0, 0, '0%', '0%', '—']
        ]) {
            outcomes = { pushes: 2, accepted, errors, logging: false };
            el('refresh').click();
            await settled();
            assert.equal(el('accepted-bar').style.width, acceptedWidth);
            assert.equal(el('errors-bar').style.width, errorWidth);
            assert.equal(el('acceptance-rate').textContent, rate);
        }
        assert.match(el('outcomes').getAttribute('aria-label'), /no delivery attempts/);
        outcomes = { pushes: 2, accepted: 3, errors: 1, logging: false };
        el('refresh').click();
        await settled();
        fail = true;
        el('window').value = '7d';
        el('window').dispatchEvent(new window.Event('change'));
        await settled();
        assert.equal(el('push-count').textContent, '—');
        assert.equal(el('accepted-bar').style.width, '0%');
        assert.equal(el('errors-bar').style.width, '0%');
        assert.equal(el('outcomes').getAttribute('aria-label'), 'Activity not loaded');
        assert.equal(el('status').dataset.state, 'error');
        assert.equal(el('status').textContent, 'Cannot load activity.');
        assert.equal(el('dashboard').getAttribute('aria-busy'), 'false');
    } finally { window.close(); }
});
