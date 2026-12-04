import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createApp } = require('../dist/application.js');
const { DatabaseError } = require('../dist/database.js');

const config = { channelcreationsecret: 'creation-secret', applicationUrl: 'push.example.com/p2p', baseRoute: '/p2p', pushServiceHosts: ['push.example.net', '*.push.example.org'] };
const p256dh = createECDH('prime256v1').generateKeys('base64url');
const auth = randomBytes(16).toString('base64url');
const deliveryDetails = { endpoint: 'https://push.example.net/abc', expirationTime: null, keys: { p256dh, auth } };

/** Starts the app with a scripted fake database; `respond(sql, values)` returns each query's result. */
async function startApp(t, respond, sendPush = async () => {}) {
    const queries = [];
    const database = {
        async query(sql, values = []) {
            queries.push({ sql, values });
            return respond(sql, values);
        }
    };
    const server = createApp({ config, database, sendPush }).listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/p2p`;
    const request = async (method, path, body, contentType = 'application/json') => {
        const response = await fetch(base + path, {
            method,
            headers: body === undefined ? {} : { 'content-type': contentType },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };
    return { queries, request };
}

const pushRequest = { MessageTitle: 'Title', MessageContent: 'Content', PushSecret: 'push-secret' };

function channelDatabase(receivers) {
    return sql => {
        if (sql.startsWith('SELECT push_secret')) return [{ push_secret: 'push-secret', icon_url: null }];
        if (sql.startsWith('DELETE FROM client')) return { affectedRows: 1 };
        if (sql.startsWith('UPDATE')) return { affectedRows: 1 };
        if (sql.startsWith('SELECT cl.token')) {
            return receivers.map((r, index) => ({ token: 'client-' + index, delivery_details: JSON.stringify(r) }));
        }
        throw new Error('Unexpected query: ' + sql);
    };
}

test('pushing updates the channel timestamp and reports settled delivery results', async t => {
    const failing = { ...deliveryDetails, endpoint: 'https://push.example.net/failing' };
    const sent = [];
    const { queries, request } = await startApp(t, channelDatabase([deliveryDetails, failing]), async (receiver, payload, options) => {
        await new Promise(resolve => setTimeout(resolve, 10));
        if (receiver.endpoint === failing.endpoint) throw new Error('push service rejected');
        sent.push({ payload: JSON.parse(payload), options });
    });

    const response = await request('POST', '/channels/news/push', { ...pushRequest, MessageTtl: 10 });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { Message: 'Push notifications sent.', Errors: 1, Successful: 1, Total: 2 });
    assert(queries.some(q => q.sql.includes('SET last_push_timestamp') && q.values[0] === 'news'));
    const activity = queries.filter(q => q.sql.includes('client SET modification_timestamp'));
    assert.deepEqual(activity.map(q => q.values), [['client-0', JSON.stringify(deliveryDetails)]],
        'only the exact endpoint reached by the push counts as active');
    assert.equal(sent[0].options.TTL, 600);
});

test('updating a client re-enables delivery and refreshes activity even if its data is unchanged', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));

    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: deliveryDetails })).status, 200);
    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: deliveryDetails, Name: 'Phone' })).status, 200);

    assert(queries.every(q => q.sql.includes('modification_timestamp = CURRENT_TIMESTAMP')));
    assert(queries.every(q => q.sql.includes('delivery_disabled = 0')));
});

test('subscription status uses the client token and channel without changing activity or sending pushes', async t => {
    const { queries, request } = await startApp(t, (sql, values) => {
        assert.equal(sql, 'SELECT token FROM subscription WHERE channel_name = ? AND client_token = ?');
        return values[0] === 'News' && values[1] === 'client' ? [{ token: 'private-subscription-token' }] : [];
    }, () => { assert.fail('Status checks must not send pushes'); });
    assert.deepEqual(await request('GET', '/clients/client/subscriptions/News'), { status: 200, body: { Subscribed: true } });
    assert.deepEqual(await request('GET', '/clients/unknown/subscriptions/News'), { status: 200, body: { Subscribed: false } });
    assert.deepEqual(await request('GET', '/clients/client/subscriptions/Other'), { status: 200, body: { Subscribed: false } });
    assert.equal(queries.length, 3);
});

test('push disables only expired endpoints and preserves their last activity', async t => {
    const expired = { ...deliveryDetails, endpoint: 'https://push.example.net/expired-410' };
    const notFound = { ...deliveryDetails, endpoint: 'https://push.example.net/expired-404' };
    const temporaryFailure = { ...deliveryDetails, endpoint: 'https://push.example.net/temporary' };
    const { queries, request } = await startApp(t, channelDatabase([deliveryDetails, expired, notFound, temporaryFailure]), async receiver => {
        if (receiver.endpoint === expired.endpoint) {
            throw Object.assign(new Error('gone'), { statusCode: 410 });
        }
        if (receiver.endpoint === notFound.endpoint) {
            throw Object.assign(new Error('not found'), { statusCode: 404 });
        }
        if (receiver.endpoint === temporaryFailure.endpoint) {
            throw Object.assign(new Error('service unavailable'), { statusCode: 503 });
        }
    });

    const response = await request('POST', '/channels/news/push', pushRequest);

    assert.deepEqual(response, {
        status: 200,
        body: { Message: 'Push notifications sent.', Errors: 3, Successful: 1, Total: 4 }
    });
    const disabled = queries.filter(q => q.sql.startsWith('UPDATE client SET delivery_disabled = 1'));
    assert.equal(disabled.length, 2);
    assert.deepEqual(disabled.map(q => q.values), [
        ['client-1', JSON.stringify(expired)],
        ['client-2', JSON.stringify(notFound)]
    ]);
    assert(disabled.every(q => q.sql.includes('delivery_details_hash = SHA2(?, 256)')),
        'a failure must not disable an endpoint updated while the request was in flight');
    assert(disabled.every(q => q.sql.includes('modification_timestamp = modification_timestamp')),
        'disabling must suppress the automatic ON UPDATE timestamp');
    assert.equal(queries.some(q => q.sql.startsWith('DELETE')), false);
    const activity = queries.filter(q => q.sql.includes('client SET modification_timestamp'));
    assert.deepEqual(activity.map(q => q.values), [['client-0', JSON.stringify(deliveryDetails)]]);
});

test('request, authentication, rate-limit and server errors do not disable delivery or record activity', async t => {
    const statuses = [400, 401, 403, 413, 429, 500, 503];
    const receivers = statuses.map(status => ({ ...deliveryDetails, endpoint: 'https://push.example.net/' + status }));
    const { queries, request } = await startApp(t, channelDatabase(receivers), async receiver => {
        throw Object.assign(new Error('provider rejected'), { statusCode: Number(new URL(receiver.endpoint).pathname.slice(1)) });
    });

    const response = await request('POST', '/channels/news/push', pushRequest);
    assert.equal(response.body.Errors, statuses.length);
    assert.equal(response.body.Successful, 0);
    assert.equal(queries.some(q => q.sql.startsWith('UPDATE client') || q.sql.startsWith('DELETE')), false);
});

test('disabled clients are skipped until PUT updates their details without losing subscriptions', async t => {
    let stored = JSON.stringify(deliveryDetails);
    let disabled = false;
    let sends = 0;
    const updated = { ...deliveryDetails, endpoint: 'https://push.example.net/replacement' };
    const { queries, request } = await startApp(t, (sql, values) => {
        if (sql.startsWith('SELECT push_secret')) return [{ push_secret: 'push-secret', icon_url: null }];
        if (sql.startsWith('SELECT cl.token')) {
            assert.match(sql, /cl\.delivery_disabled = 0/);
            return disabled ? [] : [{ token: 'client-token', delivery_details: stored }];
        }
        if (sql.startsWith('UPDATE client SET delivery_disabled = 1')) {
            if (values[0] === 'client-token' && values[1] === stored) disabled = true;
        }
        else if (sql.startsWith('UPDATE client SET delivery_details')) {
            stored = values[0];
            if (sql.includes('delivery_disabled = 0')) disabled = false;
        }
        else if (sql.startsWith('INSERT INTO client')) {
            throw new DatabaseError({ errno: 1062, fatal: false });
        }
        else if (sql.startsWith('SELECT token, delivery_details FROM client')) return [{ token: 'client-token', delivery_details: stored }];
        else if (sql.startsWith('SELECT token FROM subscription')) return [{ token: 'subscription-token' }];
        else if (!sql.startsWith('UPDATE')) throw new Error('Unexpected query: ' + sql);
        return { affectedRows: 1 };
    }, async receiver => {
        sends++;
        if (receiver.endpoint === deliveryDetails.endpoint) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    assert.equal((await request('POST', '/channels/news/push', pushRequest)).body.Errors, 1);
    assert.equal(disabled, true);
    assert.equal((await request('POST', '/clients', { DeliveryDetails: deliveryDetails })).status, 200);
    assert.equal(disabled, true, 'duplicate registration must not re-enable an expired endpoint');
    assert.deepEqual((await request('POST', '/channels/news/push', pushRequest)).body,
        { Message: 'Push notifications sent.', Errors: 0, Successful: 0, Total: 0 });
    assert.equal(sends, 1);
    assert.equal((await request('PUT', '/clients/client-token', { DeliveryDetails: updated })).status, 200);
    assert.equal((await request('POST', '/channels/news/push', pushRequest)).body.Successful, 1);
    assert.equal(sends, 2);
    assert.deepEqual((await request('GET', '/clients/client-token')).body, { Subscriptions: ['subscription-token'] });
    assert.equal(queries.some(q => q.sql.startsWith('DELETE')), false);
});

test('a delayed expired-endpoint response does not disable updated delivery details', async t => {
    let stored = JSON.stringify(deliveryDetails);
    let disabled = false;
    let beginSend;
    const sending = new Promise(resolve => { beginSend = resolve; });
    let finishSend;
    const finish = new Promise(resolve => { finishSend = resolve; });
    const { request } = await startApp(t, (sql, values) => {
        if (sql.startsWith('SELECT push_secret')) return [{ push_secret: 'push-secret', icon_url: null }];
        if (sql.startsWith('SELECT cl.token')) return [{ token: 'client-token', delivery_details: stored }];
        if (sql.startsWith('UPDATE client SET delivery_details')) stored = values[0];
        if (sql.startsWith('UPDATE client SET delivery_disabled = 1')) {
            assert.match(sql, /token = \? AND delivery_details_hash = SHA2\(\?, 256\)/);
            if (values[0] === 'client-token' && values[1] === stored) disabled = true;
        }
        return { affectedRows: 1 };
    }, async () => {
        beginSend();
        await finish;
        throw Object.assign(new Error('gone'), { statusCode: 410 });
    });

    const pushing = request('POST', '/channels/news/push', pushRequest);
    await sending;
    const updated = { ...deliveryDetails, endpoint: 'https://push.example.net/new-endpoint' };
    assert.equal((await request('PUT', '/clients/client-token', { DeliveryDetails: updated })).status, 200);
    finishSend();
    assert.equal((await pushing).body.Errors, 1);
    assert.equal(disabled, false);
});

test('purge removes never-pushed channels only after one year from creation', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 0 }));

    assert.equal((await request('DELETE', '/', { ChannelCreationSecret: config.channelcreationsecret })).status, 200);

    const channelPurge = queries.find(q => q.sql.startsWith('DELETE FROM channel'));
    assert.match(channelPurge.sql, /last_push_timestamp IS NULL AND creation_timestamp < \(NOW\(\) - INTERVAL 365 DAY\)/);
    assert.match(channelPurge.sql, /name <> 'TestChannel'/);
    const clientPurge = queries.find(q => q.sql.startsWith('DELETE FROM client'));
    assert.match(clientPurge.sql, /delivery_disabled = 1 AND modification_timestamp < \(NOW\(\) - INTERVAL 365 DAY\)/);
});

test('push payload honours optional fields and does not treat "false" as persistent', async t => {
    const sent = [];
    const { request } = await startApp(t, channelDatabase([deliveryDetails]), async (_receiver, payload) => {
        sent.push(JSON.parse(payload));
    });

    await request('POST', '/channels/news/push', { ...pushRequest, MessageIsPersistent: 'false', MessageTag: '' });
    await request('POST', '/channels/news/push', { ...pushRequest, MessageIsPersistent: 'true', ActionUrl: 'https://example.com' });

    assert.equal(sent[0].requireInteraction, false);
    assert.equal('tag' in sent[0] || 'actions' in sent[0] || 'icon' in sent[0], false);
    assert.equal(sent[1].requireInteraction, true);
    assert.equal(sent[1].actions[0].action, 'https://example.com');
});

test('JSON requests with a charset parameter are accepted; other types and invalid fields are rejected', async t => {
    const { request } = await startApp(t, () => ({ affectedRows: 1 }));
    const body = { Name: 'news', ChannelCreationSecret: 'creation-secret' };

    assert.equal((await request('POST', '/channels', body, 'application/json; charset=utf-8')).status, 201);
    assert.equal((await request('POST', '/channels', body, 'text/plain')).status, 406);
    assert.equal((await request('POST', '/channels', { ...body, Name: 42 })).status, 400);
    assert.equal((await request('POST', '/channels', { ...body, ChannelCreationSecret: 'wrong' })).status, 401);
    assert.equal((await request('POST', '/clients', { DeliveryDetails: { endpoint: 'http://internal/' } })).status, 400);
});

test('registering a known endpoint with the same keys returns the existing client and updates its details', async t => {
    let stored = JSON.stringify({ ...deliveryDetails, keys: { p256dh: p256dh + '=', auth } });
    const { queries, request } = await startApp(t, (sql, values) => {
        if (sql.startsWith('INSERT')) throw new DatabaseError({ errno: 1062, fatal: false });
        if (sql.startsWith('SELECT token, delivery_details FROM client WHERE endpoint_hash = SHA2(?, 256)')) {
            assert.deepEqual(values, [deliveryDetails.endpoint]);
            return [{ token: 'existing-token', delivery_details: stored }];
        }
        if (sql.startsWith('UPDATE client SET delivery_details')) {
            assert.doesNotMatch(sql, /delivery_disabled/);
            assert.match(sql, /modification_timestamp = CURRENT_TIMESTAMP WHERE token = \? AND endpoint_hash = SHA2\(\?, 256\)/);
            assert.deepEqual(values.slice(2), ['existing-token', deliveryDetails.endpoint]);
            stored = values[0];
            return { affectedRows: 1 };
        }
        throw new Error('Unexpected query: ' + sql);
    });
    const renewed = { ...deliveryDetails, expirationTime: 1700000000000 };

    const response = await request('POST', '/clients', { DeliveryDetails: renewed });

    assert.deepEqual(response, { status: 200, body: { Message: 'Client already existing.', ClientToken: 'existing-token' } });
    assert.equal(stored, JSON.stringify(renewed));
    assert.match(queries[0].sql, /endpoint_hash\) VALUES \(\?, \?, \?, SHA2\(\?, 256\), SHA2\(\?, 256\)\)$/);
    assert.equal(queries[0].values[4], deliveryDetails.endpoint);
});

test('registering a known endpoint with different keys is rejected without revealing or changing the client', async t => {
    const stored = JSON.stringify(deliveryDetails);
    const { queries, request } = await startApp(t, sql => {
        if (sql.startsWith('INSERT')) throw new DatabaseError({ errno: 1062, fatal: false });
        if (sql.startsWith('SELECT token, delivery_details FROM client')) return [{ token: 'existing-token', delivery_details: stored }];
        throw new Error('Unexpected query: ' + sql);
    });
    const otherKeys = [{ p256dh: createECDH('prime256v1').generateKeys('base64url'), auth }, { p256dh, auth: randomBytes(16).toString('base64url') }];

    for (const keys of otherKeys) {
        const response = await request('POST', '/clients', { DeliveryDetails: { ...deliveryDetails, keys } });
        assert.equal(response.status, 409);
        assert.doesNotMatch(JSON.stringify(response.body), /existing-token/);
    }
    assert.equal(queries.some(q => q.sql.startsWith('UPDATE')), false);
});

test('client updates store the endpoint hash and report endpoints of other clients as conflicts', async t => {
    const { queries, request } = await startApp(t, sql => {
        if (sql.startsWith('UPDATE client SET delivery_details')) throw new DatabaseError({ errno: 1062, fatal: false });
        throw new Error('Unexpected query: ' + sql);
    });

    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: deliveryDetails })).status, 409);
    assert.match(queries[0].sql, /endpoint_hash = SHA2\(\?, 256\)/);
    assert.equal(queries[0].values[2], deliveryDetails.endpoint);
});

test('database failures and unknown routes return JSON errors without internal details', async t => {
    const { request } = await startApp(t, () => {
        throw new DatabaseError({ errno: 1045, fatal: true, message: 'Access denied for user secret' });
    });

    assert.deepEqual(await request('GET', '/'), { status: 500, body: { Error: 'Unable to establish a connection to the database!' } });
    assert.deepEqual(await request('GET', '/does/not/exist'), { status: 404, body: { Error: 'Route /p2p/does/not/exist does not exist.' } });
    assert.equal((await request('PUT', '/channels', {})).status, 404);
});

test('subscribing to a protected channel requires the matching subscription secret', async t => {
    const { request } = await startApp(t, sql => {
        if (sql.startsWith('SELECT token FROM subscription')) return [];
        if (sql.startsWith('SELECT subscription_secret')) return [{ subscription_secret: 'subscribe-secret' }];
        if (sql.startsWith('SELECT delivery_details')) return [{ delivery_details: JSON.stringify(deliveryDetails), delivery_disabled: 0 }];
        return { affectedRows: 1 };
    });
    const body = { ChannelName: 'news', ClientToken: 'client-token' };

    assert.equal((await request('POST', '/subscriptions', body)).status, 401);
    assert.equal((await request('POST', '/subscriptions', { ...body, ChannelSubscriptionSecret: 'wrong' })).status, 401);
    const created = await request('POST', '/subscriptions', { ...body, ChannelSubscriptionSecret: 'subscribe-secret' });
    assert.equal(created.status, 201);
    assert.match(created.body.SubscriptionToken, /^[A-Za-z0-9]{45}$/);
});

test('a client can cancel its subscription by channel name and learns the deleted token', async t => {
    let existing = [{ token: 'subscription-token' }];
    const { queries, request } = await startApp(t, sql => {
        if (sql.startsWith('SELECT token FROM subscription')) return existing;
        if (sql.startsWith('DELETE FROM subscription')) return { affectedRows: existing.length };
        throw new Error('Unexpected query: ' + sql);
    });
    const body = { ChannelName: 'news', ClientToken: 'client-token' };

    assert.deepEqual(await request('DELETE', '/subscriptions', body),
        { status: 200, body: { Message: 'Subscription successfully deleted.', SubscriptionToken: 'subscription-token' } });
    assert.deepEqual(queries[0].values, ['news', 'client-token']);
    assert.deepEqual(queries[1].values, ['subscription-token']);
    existing = [];
    assert.equal((await request('DELETE', '/subscriptions', body)).status, 410);
    assert.equal((await request('DELETE', '/subscriptions', { ChannelName: 'news' })).status, 400);
});

test('channel metadata exposes only name and configured icon', async t => {
    const { queries, request } = await startApp(t, (_sql, values) => values[0] === 'news'
        ? [{ name: 'news', icon_url: 'https://example.com/i.png' }]
        : values[0] === 'plain' ? [{ name: 'plain', icon_url: '' }] : []);

    assert.deepEqual(await request('GET', '/channels/news'), { status: 200, body: { Name: 'news', IconUrl: 'https://example.com/i.png' } });
    assert.match(queries[0].sql, /^SELECT name, icon_url FROM channel/);
    assert.deepEqual((await request('GET', '/channels/plain')).body, { Name: 'plain', IconUrl: null });
    assert.equal((await request('GET', '/channels/missing')).status, 404);
});

test('an expired endpoint found by the subscription confirmation push is disabled', async t => {
    let observeDisabled;
    const disabledObserved = new Promise(resolve => { observeDisabled = resolve; });
    const queries = [];
    const database = {
        async query(sql, values = []) {
            queries.push({ sql, values });
            if (sql.startsWith('SELECT token FROM subscription')) return [{ token: 'subscription-token' }];
            if (sql.startsWith('SELECT delivery_details')) return [{ delivery_details: JSON.stringify(deliveryDetails), delivery_disabled: 0 }];
            if (sql.startsWith('UPDATE client SET delivery_disabled = 1')) observeDisabled();
            return { affectedRows: 1 };
        }
    };
    const server = createApp({
        config,
        database,
        sendPush: async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); }
    }).listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());

    const response = await fetch(`http://127.0.0.1:${server.address().port}/p2p/subscriptions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ChannelName: 'news', ClientToken: 'client-token' })
    });
    await response.json();
    await disabledObserved;

    const disabled = queries.find(q => q.sql.startsWith('UPDATE client SET delivery_disabled = 1'));
    assert.deepEqual(disabled.values, ['client-token', JSON.stringify(deliveryDetails)]);
});

test('new and existing subscriptions skip confirmations for disabled clients', async t => {
    for (const existing of [false, true]) {
        const { queries, request } = await startApp(t, sql => {
            if (sql.startsWith('SELECT token FROM subscription')) return existing ? [{ token: 'subscription-token' }] : [];
            if (sql.startsWith('SELECT subscription_secret')) return [{ subscription_secret: null }];
            if (sql.startsWith('SELECT delivery_details')) {
                assert.match(sql, /delivery_disabled/);
                return [{ delivery_details: JSON.stringify(deliveryDetails), delivery_disabled: 1 }];
            }
            if (sql.startsWith('INSERT INTO subscription')) return { affectedRows: 1 };
            throw new Error('Unexpected query: ' + sql);
        }, async () => assert.fail('disabled client must not receive a confirmation'));
        assert.equal((await request('POST', '/subscriptions', { ChannelName: 'news', ClientToken: 'client-token' })).status,
            existing ? 200 : 201);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(queries.some(q => q.sql.startsWith('UPDATE') || q.sql.startsWith('DELETE')), false);
    }
});

test('fractional message TTLs are sent as whole seconds', async t => {
    const sent = [];
    const { request } = await startApp(t, channelDatabase([deliveryDetails]), async (_receiver, _payload, options) => {
        sent.push(options);
    });

    await request('POST', '/channels/news/push', { ...pushRequest, MessageTtl: 0.01 });
    await request('POST', '/channels/news/push', { ...pushRequest, MessageTtl: 1.5 });

    assert.deepEqual(sent.map(options => options.TTL), [1, 90]);
});

test('delivery details exceeding the database column are rejected', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));
    const oversized = { ...deliveryDetails, endpoint: deliveryDetails.endpoint + '/' + 'x'.repeat(65536) };

    assert.equal((await request('POST', '/clients', { DeliveryDetails: oversized })).status, 400);
    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: oversized })).status, 400);
    assert.equal(queries.length, 0);
});

test('delivery keys must be base64url-encoded with a valid P-256 public key and a 16-byte auth secret', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));
    const offCurve = Buffer.from(p256dh, 'base64url');
    offCurve[64] ^= 1;
    const withKeys = keys => ({ DeliveryDetails: { ...deliveryDetails, keys: { ...deliveryDetails.keys, ...keys } } });

    assert.equal((await request('POST', '/clients', withKeys({ auth: auth + '==' }))).status, 201);
    for (const keys of [{ p256dh: 'key' }, { p256dh: offCurve.toString('base64url') }, { p256dh: p256dh.slice(0, -2) },
        { p256dh: Buffer.from(p256dh, 'base64url').toString('base64') + '!' }, { auth: 'auth' },
        { auth: randomBytes(17).toString('base64url') }, { auth: auth.slice(0, -1) + '*' }]) {
        const response = await request('POST', '/clients', withKeys(keys));
        assert.equal(response.status, 400, JSON.stringify(keys));
        assert.match(response.body.Error, /keys must be base64url-encoded/);
        assert.equal((await request('PUT', '/clients/token', withKeys(keys))).status, 400, JSON.stringify(keys));
    }
    assert.equal(queries.length, 1);
});

test('a concurrently created subscription returns the existing token instead of an error', async t => {
    let subscriptionSelects = 0;
    const { request } = await startApp(t, sql => {
        if (sql.startsWith('SELECT token FROM subscription')) {
            return subscriptionSelects++ === 0 ? [] : [{ token: 'concurrent-token' }];
        }
        if (sql.startsWith('SELECT subscription_secret')) return [{ subscription_secret: null }];
        if (sql.startsWith('SELECT delivery_details')) return [{ delivery_details: JSON.stringify(deliveryDetails), delivery_disabled: 0 }];
        if (sql.startsWith('INSERT')) throw new DatabaseError({ errno: 1062, fatal: false });
        throw new Error('Unexpected query: ' + sql);
    });

    const response = await request('POST', '/subscriptions', { ChannelName: 'news', ClientToken: 'client-token' });

    assert.deepEqual(response, { status: 200, body: { Message: 'Subscription already present!', SubscriptionToken: 'concurrent-token' } });
});

test('client endpoints must belong to an allowed push service', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));
    const at = endpoint => ({ DeliveryDetails: { ...deliveryDetails, endpoint } });

    assert.equal((await request('POST', '/clients', at('https://push.example.net/abc'))).status, 201);
    assert.equal((await request('POST', '/clients', at('https://eu.push.example.org/abc'))).status, 201);
    for (const endpoint of ['https://internal.example.com/abc', 'https://push.example.net:8443/abc', 'https://push.example.org/abc',
        'https://evil.com;.push.example.org/abc', 'https://evil.com%3b.push.example.org/abc']) {
        assert.equal((await request('POST', '/clients', at(endpoint))).status, 400, endpoint);
        assert.equal((await request('PUT', '/clients/token', at(endpoint))).status, 400, endpoint);
    }
    assert.equal(queries.length, 2);
});

test('pushes skip stored clients of disallowed push services without removing them', async t => {
    const disallowed = { ...deliveryDetails, endpoint: 'https://internal.example.com/abc' };
    const sent = [];
    const { queries, request } = await startApp(t, channelDatabase([deliveryDetails, disallowed]), async receiver => {
        sent.push(receiver.endpoint);
    });

    const response = await request('POST', '/channels/news/push', pushRequest);

    assert.deepEqual(response.body, { Message: 'Push notifications sent.', Errors: 1, Successful: 1, Total: 2 });
    assert.deepEqual(sent, [deliveryDetails.endpoint]);
    assert(!queries.some(q => q.sql.startsWith('DELETE')));
});

test('only delivery-relevant fields of DeliveryDetails are stored, in the client\'s field order', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));

    await request('POST', '/clients', { DeliveryDetails: { keys: { auth, p256dh, extra: 1 }, padding: 'x', endpoint: deliveryDetails.endpoint } });
    await request('PUT', '/clients/token', { DeliveryDetails: { ...deliveryDetails, expirationTime: 1700000000000, extra: true } });
    const invalid = await request('POST', '/clients', { DeliveryDetails: { ...deliveryDetails, expirationTime: 'soon' } });

    assert.deepEqual(queries.map(q => q.values[q.sql.startsWith('INSERT') ? 2 : 0]), [
        JSON.stringify({ keys: { auth, p256dh }, endpoint: deliveryDetails.endpoint }),
        JSON.stringify({ endpoint: deliveryDetails.endpoint, expirationTime: 1700000000000, keys: { p256dh, auth } })
    ]);
    assert.equal(invalid.status, 400);
});

test('notifications exceeding the Web Push size limit are rejected before any side effect', async t => {
    let pushes = 0;
    const { queries, request } = await startApp(t, channelDatabase([deliveryDetails]), async () => { pushes++; });

    const response = await request('POST', '/channels/news/push', { ...pushRequest, MessageContent: 'ä'.repeat(2000) });

    assert.equal(response.status, 400);
    assert.match(response.body.Error, /size limit/);
    assert.deepEqual(queries.map(q => q.sql.split(' ')[0]), ['SELECT']);
    assert.equal(pushes, 0);
    assert.equal((await request('POST', '/channels/news/push', { ...pushRequest, MessageContent: 'a'.repeat(3000) })).status, 200);
});

test('ActionUrl and IconUrl must be http(s) URLs', async t => {
    const { request } = await startApp(t, sql => sql.startsWith('SELECT push_secret')
        ? [{ push_secret: 'push-secret', icon_url: null }]
        : sql.startsWith('SELECT') ? [] : { affectedRows: 1 });
    const administration = { ChannelCreationSecret: config.channelcreationsecret };

    for (const url of ['javascript:alert(1)', 'ftp://example.com/icon.png', 'example.com/icon.png']) {
        assert.equal((await request('POST', '/channels/news/push', { ...pushRequest, ActionUrl: url })).status, 400, url);
        assert.equal((await request('POST', '/channels', { ...administration, Name: 'news', IconUrl: url })).status, 400, url);
        assert.equal((await request('PUT', '/channels/news', { ...administration, IconUrl: url })).status, 400, url);
    }
    assert.equal((await request('POST', '/channels/news/push', { ...pushRequest, ActionUrl: 'http://example.com/a' })).status, 200);
    assert.equal((await request('POST', '/channels', { ...administration, Name: 'news', IconUrl: '' })).status, 201);
    assert.equal((await request('PUT', '/channels/news', { ...administration, IconUrl: 'https://example.com/i.png' })).status, 200);
});

/** Starts the app behind a trusted loopback proxy, so requests can choose their client address. */
async function startProxiedApp(t, respond, rateLimits) {
    const database = { async query(sql) { return respond(sql); } };
    const server = createApp({ config, database, sendPush: async () => {}, trustProxy: 'loopback', rateLimits }).listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    return async (method, path, body, clientAddress) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/p2p${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...(clientAddress === undefined ? {} : { 'x-forwarded-for': clientAddress }) },
            body: JSON.stringify(body)
        });
        return { status: response.status, retryAfter: response.headers.get('retry-after') };
    };
}

const generousLimit = { maximum: 1000, windowMilliseconds: 60_000 };

test('repeated failed authentication blocks the client address temporarily', async t => {
    const request = await startProxiedApp(t, () => ({ affectedRows: 1 }),
        { failedAuthentication: { maximum: 2, windowMilliseconds: 60_000 }, clientRegistration: generousLimit });
    const wrong = { ChannelCreationSecret: 'wrong' };
    const right = { ChannelCreationSecret: config.channelcreationsecret };

    assert.equal((await request('DELETE', '/', wrong, '203.0.113.7')).status, 401);
    assert.equal((await request('PUT', '/channels/news', wrong, '203.0.113.7')).status, 401);
    const blocked = await request('DELETE', '/', right, '203.0.113.7');
    assert.equal(blocked.status, 429);
    assert(Number(blocked.retryAfter) > 0 && Number(blocked.retryAfter) <= 60);
    assert.equal((await request('POST', '/subscriptions', { ChannelName: 'news', ClientToken: 'x' }, '203.0.113.7')).status, 429);
    assert.equal((await request('DELETE', '/', right, '203.0.113.8')).status, 200, 'other addresses are unaffected');
    assert.equal((await request('POST', '/clients', { DeliveryDetails: deliveryDetails }, '203.0.113.7')).status, 201,
        'client registration is limited separately');

    for (let attempt = 0; attempt < 3; attempt++) {
        assert.equal((await request('DELETE', '/', wrong)).status, 401, 'loopback peers without proxy headers are not limited');
    }
});

test('parallel failed authentications cannot exceed the limit', async t => {
    const request = await startProxiedApp(t, async sql => {
        await new Promise(resolve => setTimeout(resolve, 50));
        return sql.startsWith('SELECT push_secret') ? [{ push_secret: 'push-secret', icon_url: null }] : [];
    }, { failedAuthentication: { maximum: 2, windowMilliseconds: 60_000 }, clientRegistration: generousLimit });

    const statuses = await Promise.all(Array.from({ length: 6 }, () =>
        request('POST', '/channels/news/push', { ...pushRequest, PushSecret: 'wrong' }, '203.0.113.20')));

    assert.deepEqual(statuses.map(response => response.status).sort(), [401, 401, 429, 429, 429, 429]);
    assert.equal((await request('POST', '/channels/news/push', pushRequest, '203.0.113.21')).status, 200,
        'successful requests are not counted');
});

test('client registrations are limited per address and IPv6 /64 prefix', async t => {
    const request = await startProxiedApp(t, () => ({ affectedRows: 1 }), { failedAuthentication: generousLimit, clientRegistration: { maximum: 2, windowMilliseconds: 60_000 } });
    const register = address => request('POST', '/clients', { DeliveryDetails: deliveryDetails }, address);

    assert.equal((await register('2001:db8:1:2::1')).status, 201);
    assert.equal((await register('2001:db8:1:2:ffff::9')).status, 201);
    assert.equal((await register('2001:db8:1:2::abcd')).status, 429);
    assert.equal((await register('2001:db8:1:3::1')).status, 201);
    assert.equal((await register('::ffff:198.51.100.1')).status, 201);
    assert.equal((await register('198.51.100.1')).status, 201);
    assert.equal((await register('198.51.100.1')).status, 429);
});

test('responses carry basic security headers and do not reveal the framework', async t => {
    const server = createApp({ config, database: { query: async () => [] }, sendPush: async () => {} }).listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());

    const response = await fetch(`http://127.0.0.1:${server.address().port}/p2p/`);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
});
