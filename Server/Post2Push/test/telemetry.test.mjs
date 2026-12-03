import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createApp } = require('../dist/application.js');
const { DatabaseError } = require('../dist/database.js');
const { notificationPage, activitySummary } = require('../dist/telemetry.js');

const config = { baseRoute: '/p2p', applicationUrl: 'broker.example/p2p', channelcreationsecret: 'maintenance', pushServiceHosts: ['push.example'] };
const push = { PushSecret: 'push-credential', MessageTitle: 'news title', MessageContent: 'private body', ActionUrl: 'https://private.example/action', MessageTag: 'private tag' };
const enabled = { management: true, logging: true, metricsToken: 'scrape-only' };

async function broker(t, activity, respond, sendPush = async () => {}) {
    const queries = [];
    const database = {
        async query(sql, values = []) {
            queries.push({ sql, values });
            return respond(sql, values);
        }
    };
    const deny = (_req, res) => res.sendStatus(403);
    const adminAuth = { login: deny, callback: deny, logout: deny, requireAdmin: deny };
    const server = createApp({ config, activity, database, sendPush, adminAuth }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/p2p`;
    return {
        queries, send: (method, path, body, headers = {}) => fetch(base + path, {
            method, headers: { 'Content-Type': 'application/json', ...headers },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
    };
}

function dispatchDb(count = 0) {
    return sql => {
        if (sql.startsWith('SELECT push_secret')) return [{ name: 'News', push_secret: push.PushSecret, icon_url: null }];
        if (sql.startsWith('SELECT cl.token')) return Array.from({ length: count }, (_, i) => ({
            token: 'private-client-' + i,
            delivery_details: JSON.stringify({ endpoint: 'https://push.example/' + i, keys: { p256dh: 'public-key', auth: 'private-auth' } })
        }));
        return { affectedRows: 1 };
    };
}

test('one completed push, canonical channel and recipient outcomes are recorded without private payload data', async t => {
    const { queries, send } = await broker(t, enabled, dispatchDb(2), async details => {
        if (details.endpoint.endsWith('/1')) throw new Error('rejected');
    });
    const path = '/channels/nEWS/push';
    assert.equal((await send('POST', path, { ...push, PushSecret: 'wrong' })).status, 401);
    assert.equal((await send('POST', path, { ...push, MessageContent: 'a'.repeat(4096) })).status, 400);
    const response = await send('POST', path, push);
    assert.deepEqual(await response.json(), { Message: 'Push notifications sent.', Total: 2, Successful: 1, Errors: 1 });
    assert.deepEqual(queries.filter(q => q.sql.includes('push_activity_')).map(q => q.values), [
        ['News', 1, 1], ['News', 'news title', 1, 1], ['News', 1, 1]
    ]);
});

test('zero-recipient pushes and independent feature switches', async t => {
    for (const [options, tables] of [
        [undefined, []], [{ management: true, logging: false }, ['minute']],
        [{ management: false, logging: true }, ['log']], [{ management: false, logging: false, metricsToken: 'token' }, ['counter']]
    ]) {
        const { send, queries } = await broker(t, options, dispatchDb());
        const response = await send('POST', '/channels/news/push', push);
        assert.deepEqual(await response.json(), { Message: 'Push notifications sent.', Total: 0, Successful: 0, Errors: 0 });
        const writes = queries.filter(q => q.sql.includes('push_activity_'));
        assert.deepEqual(writes.map(q => /INSERT INTO push_activity_(\w+)/.exec(q.sql)[1]), tables);
        for (const { values } of writes) assert.deepEqual(values.slice(-2), [0, 0]);
    }
});

test('activity write failure is observable without leaking expanded SQL or changing dispatch result', async t => {
    const errors = t.mock.method(console, 'error', () => {});
    const db = dispatchDb();
    const { send, queries } = await broker(t, enabled, sql => {
        if (sql.startsWith('INSERT INTO push_activity_log')) throw new Error('expanded SQL ' + push.MessageTitle);
        return db(sql);
    });
    assert.equal((await send('POST', '/channels/news/push', push)).status, 200);
    assert(queries.some(q => q.sql.startsWith('INSERT INTO push_activity_counter')));
    const output = errors.mock.calls.map(c => c.arguments.join(' ')).join('\n');
    assert.match(output, /Unable to record push activity/);
    assert(!output.includes(push.MessageTitle));
});

test('exporter requires a bearer token; exposes exact counters, safely escaped channel labels and no other data', async t => {
    const { send, queries } = await broker(t, enabled, () => [
        { channel_name: 'News', pushes: '9007199254740993', accepted: '1', errors: '0' },
        { channel_name: 'Quote"\\\n', pushes: '1', accepted: '0', errors: '2' }
    ]);
    for (const [path, headers] of [['/metrics?token=scrape-only', {}], ['/metrics', { authorization: 'Bearer maintenance' }]]) {
        const response = await send('GET', path, undefined, headers);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(queries.length, 0);
    const response = await send('GET', '/metrics', undefined, { authorization: 'Bearer scrape-only' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/plain;.*version=0\.0\.4/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    assert.match(text, /^post2push_pushes_total 9007199254740994$/m);
    assert.match(text, /^post2push_deliveries_accepted_total 1$/m);
    assert.match(text, /^post2push_deliveries_failed_total 2$/m);
    assert(text.includes('post2push_channel_pushes_total{channel="Quote\\"\\\\\\n"} 1\n'));
    assert(!text.includes('scrape-only'));
    assert.equal(queries.length, 1);
    assert(!queries[0].sql.includes('push_activity_log'));
});

test('metrics are absent without a configured token', async t => {
    const { send, queries } = await broker(t, { management: true, logging: true }, dispatchDb());
    assert.equal((await send('GET', '/metrics')).status, 404);
    assert.equal(queries.length, 0);
});

test('purge expires optional data with recording disabled and still works before migration', async t => {
    for (const migrated of [false, true]) {
        const { send, queries } = await broker(t, undefined, sql => {
            if (!migrated && sql.includes('push_activity_')) throw new DatabaseError({ errno: 1146, fatal: false });
            return { affectedRows: 1 };
        });
        const response = await send('DELETE', '/', { ChannelCreationSecret: config.channelcreationsecret });
        assert.deepEqual(await response.json(), { Message: `${migrated ? 5 : 3} database rows purged.` });
        assert(queries.some(q => q.sql.includes('DELETE FROM push_activity_minute') && q.sql.includes('604800')));
        assert(queries.some(q => q.sql.includes('DELETE FROM push_activity_log') && q.sql.includes('INTERVAL 7 DAY')));
        assert(!queries.some(q => q.sql.includes('push_activity_counter')));
    }
});

test('dashboard aggregates only the selected minutes and returns a bounded page of unexpired log entries', async () => {
    for (const hours of [1, 24, 168]) {
        assert.deepEqual(await activitySummary({ async query(sql, values) {
            assert.match(sql, /WHERE minute_start >/);
            assert.deepEqual(values, [hours * 3600]);
            return [{ pushes: '1', accepted: '2', errors: '0' }];
        } }, hours), { pushes: 1, accepted: 2, errors: 0 });
    }
    const database = { async query(sql, values) {
        assert.match(sql, /occurred_at >= NOW\(\) - INTERVAL \? HOUR AND id < CAST\(\? AS UNSIGNED\) ORDER BY id DESC LIMIT 51/);
        assert.deepEqual(values, [24, '9007199254740993']);
        return Array.from({ length: 51 }, (_, i) => ({ entry_id: String(60 - i), occurred_seconds: 10, channel_name: 'News', title: 'Title', accepted: 3, errors: 0 }));
    } };
    const page = await notificationPage(database, 24, '9007199254740993');
    assert.equal(page.rows.length, 50);
    assert.equal(page.next, '11');
    assert.deepEqual(page.rows[0], { id: '60', time: '1970-01-01T00:00:10.000Z', channel: 'News', title: 'Title', accepted: 3, errors: 0 });
    await assert.rejects(notificationPage(database, 24, '18446744073709551616'), /Invalid log cursor/);
    await assert.rejects(notificationPage(database, 720), /Invalid activity window/);
});
