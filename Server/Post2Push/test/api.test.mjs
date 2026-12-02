import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createApp } = require('../dist/application.js');
const { DatabaseError } = require('../dist/database.js');

const config = { channelcreationsecret: 'creation-secret', applicationUrl: 'push.example.com/p2p', baseRoute: '/p2p' };
const deliveryDetails = { endpoint: 'https://push.example.net/abc', expirationTime: null, keys: { p256dh: 'key', auth: 'auth' } };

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

test('updating a client refreshes its activity timestamp even if its data is unchanged', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 1 }));

    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: deliveryDetails })).status, 200);
    assert.equal((await request('PUT', '/clients/token', { DeliveryDetails: deliveryDetails, Name: 'Phone' })).status, 200);

    assert(queries.every(q => q.sql.includes('modification_timestamp = CURRENT_TIMESTAMP')));
});

test('push removes expired clients without deleting clients on temporary failures', async t => {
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
    const removals = queries.filter(q => q.sql.startsWith('DELETE FROM client'));
    assert.equal(removals.length, 2);
    assert.deepEqual(removals.map(q => q.values), [
        ['client-1', JSON.stringify(expired)],
        ['client-2', JSON.stringify(notFound)]
    ]);
    assert(removals.every(q => q.sql.includes('delivery_details_hash = SHA2(?, 256)')),
        'cleanup must not delete an endpoint updated while the request was in flight');
});

test('purge removes never-pushed channels only after one year from creation', async t => {
    const { queries, request } = await startApp(t, () => ({ affectedRows: 0 }));

    assert.equal((await request('DELETE', '/', { ChannelCreationSecret: config.channelcreationsecret })).status, 200);

    const channelPurge = queries.find(q => q.sql.startsWith('DELETE FROM channel'));
    assert.match(channelPurge.sql, /last_push_timestamp IS NULL AND creation_timestamp < \(NOW\(\) - INTERVAL 365 DAY\)/);
    assert.match(channelPurge.sql, /name <> 'TestChannel'/);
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

test('duplicate client registration returns the existing token for identical delivery details', async t => {
    const { queries, request } = await startApp(t, sql => {
        if (sql.startsWith('INSERT')) throw new DatabaseError({ errno: 1062, fatal: false });
        return [{ token: 'existing-token' }];
    });

    const response = await request('POST', '/clients', { DeliveryDetails: deliveryDetails });

    assert.deepEqual(response, { status: 200, body: { Message: 'Client already existing.', ClientToken: 'existing-token' } });
    assert.equal(queries[1].values[0], JSON.stringify(deliveryDetails));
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
        if (sql.startsWith('SELECT delivery_details')) return [{ delivery_details: JSON.stringify(deliveryDetails) }];
        return { affectedRows: 1 };
    });
    const body = { ChannelName: 'news', ClientToken: 'client-token' };

    assert.equal((await request('POST', '/subscriptions', body)).status, 401);
    assert.equal((await request('POST', '/subscriptions', { ...body, ChannelSubscriptionSecret: 'wrong' })).status, 401);
    const created = await request('POST', '/subscriptions', { ...body, ChannelSubscriptionSecret: 'subscribe-secret' });
    assert.equal(created.status, 201);
    assert.match(created.body.SubscriptionToken, /^[A-Za-z0-9]{45}$/);
});

test('an expired endpoint found by the subscription confirmation push is removed', async t => {
    let observeRemoval;
    const removalObserved = new Promise(resolve => { observeRemoval = resolve; });
    const queries = [];
    const database = {
        async query(sql, values = []) {
            queries.push({ sql, values });
            if (sql.startsWith('SELECT token FROM subscription')) return [{ token: 'subscription-token' }];
            if (sql.startsWith('SELECT delivery_details')) return [{ delivery_details: JSON.stringify(deliveryDetails) }];
            if (sql.startsWith('DELETE FROM client')) observeRemoval();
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
    await removalObserved;

    const removal = queries.find(q => q.sql.startsWith('DELETE FROM client'));
    assert.deepEqual(removal.values, ['client-token', JSON.stringify(deliveryDetails)]);
});
