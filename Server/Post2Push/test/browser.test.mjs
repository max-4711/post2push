import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { BroadcastChannel } from 'node:worker_threads';
import { IDBFactory } from 'fake-indexeddb';
import { JSDOM } from 'jsdom';
import { configurePublicFile } from '../scripts/package.mjs';

const configuration = {
    APP_URL: 'push.example.com/notifications',
    BASE_ROUTE: 'notifications',
    VAPID_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url')
};
const script = name => configurePublicFile(name, readFileSync(new URL(`../dist/public/${name}`, import.meta.url), 'utf8'), configuration);
const payload = { title: 'A notification', body: 'Hello\nworld', timestamp: 1, actions: [
    { action: 'https://example.org/details', title: 'Details' }, { action: 'dismiss', title: 'Close' }
] };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const plain = value => JSON.parse(JSON.stringify(value));

function shared() {
    const context = vm.createContext({ indexedDB: new IDBFactory(), console, URL, URLSearchParams, AbortSignal, atob, Uint8Array, Error });
    vm.runInContext(script('shared.js'), context);
    return context.Post2Push;
}

test('history uses receipt time, preserves same-tag deliveries, expires exactly at 24 hours and supports individual/all deletion', async () => {
    const api = shared();
    const now = 1_800_000_000_000;
    const notification = api.message({ ...payload, timestamp: now + api.historyLifetime, tag: 'same' });
    await api.history('add', { ...notification, id: 'old', receivedAt: now - api.historyLifetime + 1 }, now);
    await api.history('add', { ...notification, id: 'new', receivedAt: now }, now);
    assert.deepEqual(plain(await api.history('list', undefined, now)).map(entry => entry.id), ['new', 'old']);
    assert.deepEqual(plain(await api.history('list', undefined, now + 1)).map(entry => entry.id), ['new']);
    await api.history('add', { ...notification, id: 'another', receivedAt: now + 2 }, now + 2);
    assert.deepEqual(plain(await api.history('delete', 'new', now + 2)).map(entry => entry.id), ['another']);
    assert.deepEqual(plain(await api.history('clear', undefined, now + 2)), []);
});

test('concurrent history writes do not overwrite each other', async () => {
    const api = shared();
    await Promise.all(Array.from({ length: 10 }, (_, id) =>
        api.history('add', { ...api.message(payload), id: String(id), receivedAt: Date.now() })));
    assert.equal((await api.history('list')).length, 10);
});

test('payload normalization rejects invalid data and unsafe URLs while retaining optional notification fields', () => {
    const api = shared();
    assert.throws(() => api.message(null), /Invalid notification/);
    assert.throws(() => api.message({ title: 'test', body: {} }), /Invalid notification/);
    const value = api.message({ ...payload, icon: 'javascript:alert(1)', badge: 'https://example.org/badge',
        requireInteraction: 'false', tag: '', actions: [
            { action: 'javascript:alert(1)', title: 'Unsafe' },
            { action: 'https://user:secret@example.org/', title: 'Credentials' },
            ...payload.actions
        ] });
    assert.equal(value.icon, undefined);
    assert.equal(value.badge, 'https://example.org/badge');
    assert.equal(value.tag, undefined);
    assert.equal(value.requireInteraction, false);
    assert.equal(value.actions.length, 2);
    assert.equal(api.target(value), 'https://example.org/details');
});

test('subscription links support legacy queries, encoded secrets and fragment precedence, ignoring author-supplied logos', () => {
    const api = shared();
    assert.deepEqual(plain(api.subscriptionLink('?channel=News&secret=a%26b%3D%23&icon=https%3A%2F%2Fexample.org%2Flogo', '')),
        { name: 'News', secret: 'a&b=#' });
    assert.equal(api.subscriptionLink('?channel=Old', '#channel=New&secret=private').name, 'New');
    assert.equal(api.subscriptionLink('', ''), undefined);
    assert.throws(() => api.subscriptionLink('?channel=bad-name', ''), /channelInvalid/);
    assert.equal(api.language(['fr-FR', 'de-DE', 'en']), 'de');
    assert.equal(api.language(['en-GB', 'de']), 'en');
    assert.equal(api.language(['fr']), 'en');
});

test('browser display names distinguish Chromium variants and iOS browsers and omit unknown agents', () => {
    const api = shared();
    for (const [agent, expected] of [
        ['Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.80', 'Edge 130.0.2849.80'],
        ['Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0', 'Opera 115.0.0.0'],
        ['Chrome/130.0.0.0 SamsungBrowser/27.0', 'Samsung Internet 27.0'],
        ['Version/18.1 Mobile/15E148 Safari/604.1', 'Safari 18.1'],
        ['CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1', 'Chrome 130.0.6723.90'],
        ['FxiOS/132.0 Mobile/15E148 Safari/605.1.15', 'Firefox 132.0'],
        ['Firefox/132.0', 'Firefox 132.0'],
        ['unknown', undefined]
    ]) assert.equal(api.browserName(agent), expected);
});

test('broker sends optional names for registration, update and recovery', async () => {
    const api = shared();
    for (const tokens of [[], ['existing']]) {
        const bodies = [];
        const broker = new api.Broker(async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            return options.method === 'PUT' ? json({ Error: 'Missing' }, 404) : json({ ClientToken: 'new' }, 201);
        }, () => tokens, () => {});
        await broker.updateClient({ endpoint: 'current' }, 'Firefox 132.0');
        assert(bodies.length > 0);
        assert(bodies.every(body => body.Name === 'Firefox 132.0'));
    }
});

test('legacy cookies retain client-first token ordering; malformed tokens are not silently overwritten', () => {
    const api = shared();
    assert.deepEqual(plain(api.cookieTokens('other=x; SubscriptionsCookie=["client","sub1","sub2"]')), ['client', 'sub1', 'sub2']);
    assert.deepEqual(plain(api.cookieTokens('SubscriptionsCookie=%5B%22client%22%5D')), ['client']);
    assert.deepEqual(plain(api.cookieTokens('SubscriptionsCookie=undefined')), []);
    assert.throws(() => api.cookieTokens('SubscriptionsCookie=["client",null]'), /Invalid saved/);
    assert.throws(() => api.cookieTokens('SubscriptionsCookie=%bad'));
});

test('broker updates an existing client and deduplicates subscription tokens without losing legacy tokens', async () => {
    const api = shared();
    let tokens = ['old-client', 'old-sub'];
    const calls = [];
    const broker = new api.Broker(async (url, options) => {
        calls.push([url, options.method, JSON.parse(options.body)]);
        return json(options.method === 'PUT' ? { Message: 'Updated' } : { SubscriptionToken: 'new-sub' });
    }, () => tokens, value => { tokens = value; });
    assert.equal(await broker.updateClient({ endpoint: 'current' }), 'old-client');
    await broker.subscribe({ name: 'News', secret: 'secret' }, 'old-client');
    await broker.subscribe({ name: 'News', secret: 'secret' }, 'old-client');
    assert.deepEqual(plain(tokens), ['old-client', 'old-sub', 'new-sub']);
    assert.deepEqual(calls[0], ['https://push.example.com/notifications/clients/old-client', 'PUT', { DeliveryDetails: { endpoint: 'current' } }]);
    assert.deepEqual(calls[1][2], { ChannelName: 'News', ClientToken: 'old-client', ChannelSubscriptionSecret: 'secret' });
});

test('broker recovers only missing/conflicting clients and does not discard tokens when registration fails', async () => {
    const api = shared();
    for (const status of [404, 409, 500, 429]) {
        let tokens = ['old', 'sub'];
        const methods = [];
        const broker = new api.Broker(async (_url, options) => {
            methods.push(options.method);
            return options.method === 'PUT' ? json({ Error: 'Rejected' }, status) : json({ ClientToken: 'new' }, 201);
        }, () => tokens, value => { tokens = value; });
        if ([404, 409].includes(status)) {
            assert.equal(await broker.updateClient({}), 'new');
            assert.deepEqual(plain(tokens), ['new']);
            assert.deepEqual(methods, ['PUT', 'POST']);
        } else {
            await assert.rejects(broker.updateClient({}), /Rejected/);
            assert.deepEqual(tokens, ['old', 'sub']);
            assert.deepEqual(methods, ['PUT']);
        }
    }
    let tokens = ['old', 'sub'];
    const broker = new api.Broker(async (_url, options) => json({ Error: 'Rejected' }, options.method === 'PUT' ? 404 : 500),
        () => tokens, value => { tokens = value; });
    await assert.rejects(broker.updateClient({}), /Rejected/);
    assert.deepEqual(tokens, ['old', 'sub']);
    const invalid = new api.Broker(async () => json({ ClientToken: null }), () => [], value => { tokens = value; });
    await assert.rejects(invalid.updateClient({}), /Invalid client token/);
    await assert.rejects(new api.Broker(async () => json({ SubscriptionToken: null }), () => tokens, value => { tokens = value; })
        .subscribe({ name: 'News', secret: '' }, 'old'), /Invalid subscription token/);
});

function serviceWorker({ indexedDB = new IDBFactory(), windowClients, broadcastChannel } = {}) {
    const listeners = new Map();
    const notifications = [];
    const opened = [];
    const messages = [];
    const windows = [{ url: 'https://example.org/already', focus: async () => { opened.push('focus'); }, postMessage: message => messages.push(message) }];
    const self = {
        addEventListener: (name, callback) => listeners.set(name, callback),
        skipWaiting: async () => {}, registration: { showNotification: async (...args) => notifications.push(args) },
        clients: { claim: async () => {}, matchAll: async () => windowClients ?? windows, openWindow: async url => { opened.push(url); } }
    };
    const context = vm.createContext({ self, indexedDB, BroadcastChannel: broadcastChannel, console, URL, URLSearchParams, AbortSignal, atob,
        Uint8Array, importScripts: () => {}, crypto: { randomUUID: () => 'notification-id' } });
    vm.runInContext(script('shared.js'), context);
    vm.runInContext(script('worker.js'), context);
    async function dispatch(name, event) {
        let pending = Promise.resolve();
        listeners.get(name)({ ...event, waitUntil: promise => { pending = promise; } });
        await pending;
    }
    return { api: context.Post2Push, dispatch, notifications, opened, messages };
}

test('worker persists received notifications, broadcasts changes and shows the original payload options with a default click URL', async () => {
    const worker = serviceWorker();
    await worker.dispatch('push', { data: { json: () => ({ ...payload, requireInteraction: true, tag: 'channel', icon: 'https://example.org/icon' }) } });
    const entries = await worker.api.history('list');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].title, payload.title);
    assert.equal(entries[0].timestamp, 1);
    assert.equal(worker.notifications[0][1].data.url, 'https://example.org/details');
    assert.equal(worker.notifications[0][1].requireInteraction, true);
    assert.equal(worker.notifications[0][1].tag, 'channel');
    assert.equal(worker.notifications[0][1].icon, 'https://example.org/icon');
    assert.equal(worker.messages[0].type, 'history-updated');
});

test('worker still notifies open windows when BroadcastChannel fails', async () => {
    const worker = serviceWorker({ broadcastChannel: class {
        constructor() { throw new Error('Broadcast unavailable'); }
    } });
    await worker.dispatch('push', { data: { json: () => payload } });
    assert.equal((await worker.api.history('list')).length, 1);
    assert.equal(worker.messages[0].type, 'history-updated');
    assert.equal(worker.notifications.length, 1);
});

test('worker still displays notifications on storage failure and reports it; malformed payload rejects the event', async () => {
    const worker = serviceWorker();
    worker.api.history = async () => { throw new Error('Storage unavailable'); };
    await worker.dispatch('push', { data: { json: () => payload } });
    assert.equal(worker.notifications.length, 1);
    assert.equal(worker.messages[0].type, 'history-error');
    await assert.rejects(worker.dispatch('push', { data: { json: () => null } }), /Invalid notification/);
});

test('worker opens default and explicit URLs, focuses matching windows, dismisses without opening and rejects unsafe targets', async () => {
    const worker = serviceWorker();
    let closed = 0;
    const notification = data => ({ data, close: () => { closed++; } });
    await worker.dispatch('notificationclick', { action: '', notification: notification({ url: 'https://example.org/details' }) });
    await worker.dispatch('notificationclick', { action: 'https://example.org/already', notification: notification({}) });
    await worker.dispatch('notificationclick', { action: 'dismiss', notification: notification({ url: 'https://example.org/details' }) });
    await worker.dispatch('notificationclick', { action: 'javascript:alert(1)', notification: notification({ url: 'javascript:alert(2)' }) });
    await worker.dispatch('notificationclick', { action: '', notification: {
        ...notification({}), actions: [{ action: 'https://example.org/legacy', title: 'Details' }]
    } });
    assert.deepEqual(worker.opened, ['https://example.org/details', 'focus', 'https://push.example.com/notifications/public/subscribe.html', 'https://example.org/legacy']);
    assert.equal(closed, 5);
});

async function until(condition) {
    for (let i = 0; i < 100; i++) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Browser operation did not settle');
}

function browser(t, { path = 'subscribe.html', params = '', languages = ['en'], permission = 'granted',
    tokens, channels, request, icons = {}, existingSubscription = true, expired = false, standalone = false,
    userAgent = 'Mozilla/5.0 Firefox/132.0', subscribed = false, permissionResult = permission,
    indexedDB = new IDBFactory(), broadcastChannel } = {}) {
    const dom = new JSDOM(readFileSync(new URL(`../dist/public/${path}`, import.meta.url), 'utf8'), {
        url: `https://push.example.com/notifications/public/${path}${params}`, runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    const calls = [];
    const iconRequests = [];
    let permissionRequests = 0;
    let subscribeRequests = 0;
    let subscriptionReads = 0;
    let unsubscriptions = 0;
    Object.defineProperty(window.navigator, 'languages', { value: languages });
    Object.defineProperty(window.navigator, 'userAgent', { value: userAgent });
    window.matchMedia = () => ({ matches: standalone });
    Object.defineProperty(window, 'isSecureContext', { value: true });
    window.indexedDB = indexedDB;
    window.BroadcastChannel = broadcastChannel;
    window.AbortSignal = AbortSignal;
    window.PushManager = class {};
    window.Notification = { permission, requestPermission: async () => { permissionRequests++; return permissionResult; } };
    const subscription = {
        expirationTime: expired ? Date.now() - 1 : null,
        toJSON: () => ({ endpoint: 'https://push.example.org/current', keys: { p256dh: 'key', auth: 'auth' } }),
        unsubscribe: async () => { unsubscriptions++; return true; }
    };
    const registered = { active: {}, pushManager: {
        getSubscription: async () => { subscriptionReads++; return existingSubscription ? subscription : null; },
        subscribe: async options => {
            subscribeRequests++;
            assert.equal(options.userVisibleOnly, true);
            assert.equal(options.applicationServerKey.length, 65);
            return subscription;
        }
    } };
    let messagesStarted = false;
    const serviceWorkerContainer = Object.assign(new window.EventTarget(), {
        register: async () => registered, ready: Promise.resolve(registered),
        startMessages: () => { messagesStarted = true; }
    });
    Object.defineProperty(window.navigator, 'serviceWorker', { value: serviceWorkerContainer });
    window.fetch = async (url, options) => {
        const channel = options.method === 'GET' && /\/channels\/([^/]+)$/.exec(url);
        if (channel) {
            const name = decodeURIComponent(channel[1]);
            iconRequests.push(name);
            return name in icons ? json({ Name: name, IconUrl: icons[name] }) : json({ Error: 'Channel not existing' }, 404);
        }
        calls.push({ url, method: options.method, body: options.body === undefined ? undefined : JSON.parse(options.body) });
        if (request) return request(url, options, calls);
        if (options.method === 'GET') return json({ Subscribed: subscribed });
        return json(url.endsWith('/subscriptions') ? { SubscriptionToken: `sub-${calls.length}` } :
            options.method === 'PUT' ? { Message: 'Updated' } : { ClientToken: 'client' }, options.method === 'PUT' ? 200 : 201);
    };
    window.confirm = () => true;
    if (tokens) window.document.cookie = `SubscriptionsCookie=${JSON.stringify(tokens)}; path=/`;
    if (channels) window.localStorage.setItem('Post2PushChannels', JSON.stringify(channels));
    vm.runInContext(script('shared.js'), dom.getInternalVMContext());
    let pendingHistory = 0;
    const originalHistory = window.Post2Push.history;
    window.Post2Push.history = async (...args) => {
        pendingHistory++;
        try { return await originalHistory(...args); }
        finally { pendingHistory--; }
    };
    t.after(async () => {
        await until(() => pendingHistory === 0);
        dom.window.close();
    });
    vm.runInContext(script('client.js'), dom.getInternalVMContext());
    const submit = id => window.document.getElementById(id).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    const value = (id, value) => { window.document.getElementById(id).value = value; };
    const settled = () => until(() => !window.document.querySelector('button[data-operation]:disabled'));
    return { window, calls, iconRequests, submit, value, settled, historySettled: () => until(() => pendingHistory === 0),
        workerMessage: data => {
            if (messagesStarted) serviceWorkerContainer.dispatchEvent(new window.MessageEvent('message', { data }));
        },
        counts: () => ({ permissionRequests, subscribeRequests, subscriptionReads }), unsubscriptions: () => unsubscriptions };
}

test('incoming pushes update the open inbox and action links immediately through either update channel', async t => {
    for (const transport of ['service-worker', 'broadcast']) {
        const indexedDB = new IDBFactory();
        const openChannels = [];
        const broadcastChannel = transport === 'broadcast' ? class extends BroadcastChannel {
            constructor(name) { super(name); openChannels.push(this); }
        } : undefined;
        t.after(() => { for (const channel of openChannels) channel.close(); });
        const app = browser(t, { indexedDB, broadcastChannel, standalone: true });
        await app.historySettled();
        const worker = serviceWorker({ indexedDB, broadcastChannel,
            windowClients: transport === 'broadcast' ? [] : [{ postMessage: app.workerMessage }] });
        await worker.dispatch('push', { data: { json: () => payload } });
        await until(() => app.window.document.querySelectorAll('.notification').length === 1);
        const links = app.window.document.querySelectorAll('#history .actions a');
        assert.equal(links.length, 1);
        assert.equal(links[0].textContent, 'Details');
        assert.equal(links[0].href, 'https://example.org/details');
        assert.equal(links[0].rel, 'noopener noreferrer');
        assert.equal(app.window.document.getElementById('history-count').textContent, '1');
        assert.equal(app.calls.length, 0);
    }
});

test('refocusing the inbox refreshes history if an update message was missed', async t => {
    const app = browser(t);
    await app.historySettled();
    const api = app.window.Post2Push;
    await api.history('add', { ...api.message(payload), id: 'missed', receivedAt: Date.now() });
    assert.equal(app.window.document.querySelectorAll('.notification').length, 0);
    app.window.dispatchEvent(new app.window.Event('focus'));
    await until(() => app.window.document.querySelectorAll('.notification').length === 1);
});

test('invitation displays configured logo and language without initiating push registration', async t => {
    const app = browser(t, { params: '#channel=News&secret=a%26b&icon=https%3A%2F%2Fevil.example%2Flogo', languages: ['fr', 'de-DE'],
        icons: { News: 'https://example.org/channel-logo' } });
    assert.equal(app.window.document.documentElement.lang, 'de');
    assert.equal(app.window.document.querySelector('#invite-channel strong').textContent, 'News');
    await until(() => app.window.document.querySelector('#invite-channel img').src === 'https://example.org/channel-logo');
    assert.deepEqual(app.iconRequests, ['News']);
    assert.equal(app.window.document.getElementById('manual-fields').hidden, true);
    assert.equal(app.window.location.hash, '');
    assert.equal(app.calls.length, 0);
    assert.deepEqual(app.counts(), { permissionRequests: 0, subscribeRequests: 0, subscriptionReads: 0 });
    app.submit('subscribe-form');
    await app.settled();
    assert.equal(app.calls[1].body.ChannelSubscriptionSecret, 'a&b');
    assert.deepEqual(JSON.parse(app.window.localStorage.getItem('Post2PushChannels')), [{ name: 'News', secret: 'a&b' }]);
    assert.match(app.window.document.getElementById('feedback').textContent, /Abonniert/);
});

test('client preserves cookie registration, reuses current push details, remembers successful subscriptions and prevents concurrent submits', async t => {
    const app = browser(t, { tokens: ['legacy-client', 'legacy-sub'] });
    app.value('channel', 'News');
    app.value('secret', 'private');
    app.submit('subscribe-form');
    app.submit('subscribe-form');
    await app.settled();
    assert.equal(app.calls.length, 2);
    assert.equal(app.calls[0].method, 'PUT');
    assert.match(app.calls[0].url, /clients\/legacy-client$/);
    assert.equal(app.calls[0].body.DeliveryDetails.endpoint, 'https://push.example.org/current');
    assert.equal(app.calls[0].body.Name, 'Firefox 132.0');
    assert.deepEqual(JSON.parse(app.window.localStorage.getItem('Post2PushTokens')), ['legacy-client', 'legacy-sub', 'sub-2']);
    assert.deepEqual(app.counts(), { permissionRequests: 0, subscribeRequests: 0, subscriptionReads: 1 });
    assert.equal(app.window.document.getElementById('reconnect').hidden, false);
});

test('invitation recognizes legacy server membership and still updates delivery details on re-subscribe', async t => {
    const app = browser(t, { params: '?channel=News&secret=private', tokens: ['legacy-client', 'legacy-sub'], subscribed: true });
    await until(() => !app.window.document.getElementById('invite-status').hidden);
    assert.equal(app.calls.length, 1);
    assert.match(app.calls[0].url, /clients\/legacy-client\/subscriptions\/News$/);
    assert.equal(app.calls[0].method, 'GET');
    assert.equal(app.window.document.getElementById('subscribe-button').textContent, 'Re-subscribe');
    assert.equal(app.window.document.body.dataset.invitation, undefined);
    assert.deepEqual(app.counts(), { permissionRequests: 0, subscribeRequests: 0, subscriptionReads: 0 });
    app.submit('subscribe-form');
    await app.settled();
    assert.equal(app.calls[1].method, 'PUT');
    assert.equal(app.calls[1].body.Name, 'Firefox 132.0');
    assert.equal(app.calls[2].body.ChannelName, 'News');
});

test('invitation status follows unsubscribe and re-subscribe of a remembered channel', async t => {
    const app = browser(t, { params: '#channel=News', tokens: ['client', 'sub-news'],
        channels: [{ name: 'News', secret: '' }], subscribed: true, request: (_url, options) => {
            if (options.method === 'GET') return json({ Subscribed: true });
            if (options.method === 'DELETE') return json({ Message: 'Deleted', SubscriptionToken: 'sub-news' });
            if (options.method === 'PUT') return json({ Message: 'Updated' });
            return json({ SubscriptionToken: 'sub-new' });
        } });
    await until(() => !app.window.document.getElementById('invite-status').hidden);
    app.window.document.querySelector('#channel-list button.quiet').click();
    await app.settled();
    assert.equal(app.window.document.getElementById('invite-status').hidden, true);
    assert.equal(app.window.document.getElementById('subscribe-button').textContent, 'Subscribe');
    app.submit('subscribe-form');
    await app.settled();
    assert.equal(app.window.document.getElementById('invite-status').hidden, false);
    assert.equal(app.window.document.getElementById('subscribe-button').textContent, 'Re-subscribe');
});

test('reconnecting a remembered channel updates the invitation status', async t => {
    const app = browser(t, { params: '#channel=News', tokens: ['client'], channels: [{ name: 'News', secret: '' }] });
    await until(() => app.calls.some(call => call.method === 'GET'));
    app.window.document.getElementById('show-inbox').click();
    app.window.document.getElementById('reconnect').click();
    await app.settled();
    assert.equal(app.window.document.getElementById('invite-status').hidden, false);
    assert.equal(app.window.document.getElementById('subscribe-button').textContent, 'Re-subscribe');
});

test('unsubscribed invitations expose the inbox without subscribing, including Home Screen launches', async t => {
    const app = browser(t, { params: '#channel=News', tokens: ['client'] });
    await app.historySettled();
    assert.equal(app.window.document.getElementById('invite-status').hidden, true);
    assert.equal(app.window.document.body.dataset.invitation, 'true');
    app.window.document.getElementById('show-inbox').click();
    assert.equal(app.window.document.body.dataset.invitation, undefined);
    assert.equal(app.window.document.getElementById('invitation').hidden, false);
    const installed = browser(t, { params: '#channel=News&secret=private', standalone: true });
    assert.equal(installed.window.document.body.dataset.invitation, undefined);
    assert.equal(installed.window.document.getElementById('channel').value, 'News');
    assert.equal(installed.window.location.hash, '');
    assert.deepEqual(installed.counts(), { permissionRequests: 0, subscribeRequests: 0, subscriptionReads: 0 });
});

test('permission is requested synchronously on submit, never on page load', async t => {
    const app = browser(t, { params: '#channel=News', permission: 'default', permissionResult: 'granted', existingSubscription: false });
    await app.historySettled();
    assert.equal(app.counts().permissionRequests, 0);
    assert.equal(app.calls.length, 0);
    app.submit('subscribe-form');
    assert.equal(app.counts().permissionRequests, 1);
    assert.equal(app.counts().subscriptionReads, 0);
    await app.settled();
    assert.equal(app.counts().subscribeRequests, 1);
    assert.equal(app.calls[0].body.Name, 'Firefox 132.0');
});

test('invitation status errors are visible and do not prevent troubleshooting re-subscription', async t => {
    const app = browser(t, { params: '#channel=News', tokens: ['client'], request: (_url, options) =>
        options.method === 'GET' ? json({ Error: 'Unavailable' }, 500) :
            json(options.method === 'PUT' ? { Message: 'Updated' } : { SubscriptionToken: 'sub' }) });
    await until(() => app.window.document.getElementById('feedback').dataset.kind === 'error');
    assert.match(app.window.document.getElementById('feedback').textContent, /Unavailable/);
    app.submit('subscribe-form');
    await app.settled();
    assert.equal(app.window.document.getElementById('feedback').dataset.kind, 'success');
});

test('a delayed invitation status check cannot overwrite successful subscription feedback', async t => {
    let resolveStatus;
    const status = new Promise(resolve => { resolveStatus = resolve; });
    const app = browser(t, { params: '#channel=News', tokens: ['client'], request: (_url, options) =>
        options.method === 'GET' ? status :
            json(options.method === 'PUT' ? { Message: 'Updated' } : { SubscriptionToken: 'sub' }) });
    app.submit('subscribe-form');
    await app.settled();
    resolveStatus(json({ Subscribed: false }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(app.window.document.getElementById('invite-status').hidden, false);
    assert.equal(app.window.document.getElementById('subscribe-button').textContent, 'Re-subscribe');
    assert.match(app.window.document.getElementById('feedback').textContent, /^Subscribed/);
});

test('re-subscription recovers a purged client, recreates all saved channels and reports partial failures without losing their details', async t => {
    const channels = [{ name: 'News', secret: 'one' }, { name: 'Alerts', secret: 'two' }];
    const app = browser(t, { tokens: ['deleted', 'old-sub'], channels, request: (url, options) => {
        const body = JSON.parse(options.body);
        if (options.method === 'PUT') return json({ Error: 'Missing' }, 404);
        if (url.endsWith('/clients/')) return json({ ClientToken: 'replacement' }, 201);
        return body.ChannelName === 'News' ? json({ SubscriptionToken: 'new-sub' }, 201) : json({ Error: 'Invalid secret' }, 401);
    } });
    app.window.document.getElementById('reconnect').click();
    await app.settled();
    assert.deepEqual(app.calls.slice(2).map(call => call.body.ClientToken), ['replacement', 'replacement']);
    assert.deepEqual(app.calls.slice(2).map(call => call.body.ChannelSubscriptionSecret), ['one', 'two']);
    assert.deepEqual(JSON.parse(app.window.localStorage.getItem('Post2PushTokens')), ['replacement', 'new-sub']);
    assert.equal(JSON.parse(app.window.localStorage.getItem('Post2PushChannels')).length, 2);
    assert.match(app.window.document.getElementById('feedback').textContent, /Alerts: Invalid secret/);
    assert.equal(app.window.document.getElementById('feedback').dataset.kind, 'error');
});

test('denied permission and API failures leave buttons usable and do not remember unsuccessful subscriptions', async t => {
    const denied = browser(t, { permission: 'denied' });
    denied.value('channel', 'News');
    denied.submit('subscribe-form');
    await denied.settled();
    assert.equal(denied.calls.length, 0);
    assert.match(denied.window.document.getElementById('feedback').textContent, /Allow notifications/);
    const failing = browser(t, { request: () => json({ Error: 'Unavailable' }, 500) });
    failing.value('channel', 'News');
    failing.submit('subscribe-form');
    await failing.settled();
    assert.equal(failing.window.localStorage.getItem('Post2PushChannels'), null);
    assert.equal(failing.window.localStorage.getItem('Post2PushTokens'), null);
    assert.match(failing.window.document.getElementById('feedback').textContent, /Unavailable/);
});

test('client creates missing push subscriptions and replaces only subscriptions with a known expired timestamp', async t => {
    for (const options of [{ existingSubscription: false, expectedUnsubscribe: 0 }, { expired: true, expectedUnsubscribe: 1 }]) {
        const app = browser(t, options);
        app.value('channel', 'News');
        app.submit('subscribe-form');
        await app.settled();
        assert.equal(app.counts().subscribeRequests, 1);
        assert.equal(app.unsubscriptions(), options.expectedUnsubscribe);
        assert.equal(app.calls.length, 2);
    }
});

test('successful API operations report local token-storage failure instead of claiming full success', async () => {
    const api = shared();
    const broker = new api.Broker(async () => json({ ClientToken: 'new-client' }, 201),
        () => [], () => { throw new Error('Storage denied'); });
    await assert.rejects(broker.updateClient({}), error => error instanceof api.StorageError && error.message === 'Storage denied');
});

test('unsubscribing cancels the server subscription before forgetting the channel; legacy logos are replaced by configured ones', async t => {
    const channels = [{ name: 'News', secret: 'one', icon: 'https://evil.example/legacy' }, { name: 'Alerts', secret: 'two' }];
    let deleteStatus = 200;
    const app = browser(t, { tokens: ['client', 'sub-news', 'sub-alerts'], channels, icons: { News: 'https://example.org/news' },
        request: () => deleteStatus === 200 ? json({ Message: 'Deleted', SubscriptionToken: 'sub-news' }) : json({ Error: 'Failed' }, deleteStatus) });
    const logos = () => [...app.window.document.querySelectorAll('#channel-list img')].map(image => image.getAttribute('src'));
    await until(() => logos()[0] === 'https://example.org/news');
    assert.equal(logos()[1], './icon_128.png');
    const saved = () => JSON.parse(app.window.localStorage.getItem('Post2PushChannels')).map(channel => channel.name);
    const unsubscribe = async name => {
        [...app.window.document.querySelectorAll('#channel-list li')].find(row => row.textContent.includes(name))
            .querySelector('button.quiet').click();
        await app.settled();
    };

    deleteStatus = 500;
    await unsubscribe('News');
    assert.deepEqual(saved(), ['News', 'Alerts'], 'a failed cancellation keeps the channel');
    assert.equal(app.window.document.getElementById('feedback').dataset.kind, 'error');

    deleteStatus = 200;
    await unsubscribe('News');
    assert.deepEqual(app.calls.at(-1), { url: 'https://push.example.com/notifications/subscriptions', method: 'DELETE',
        body: { ChannelName: 'News', ClientToken: 'client' } });
    assert.deepEqual(saved(), ['Alerts']);
    assert.deepEqual(JSON.parse(app.window.localStorage.getItem('Post2PushTokens')), ['client', 'sub-alerts']);

    deleteStatus = 410;
    await unsubscribe('Alerts');
    assert.deepEqual(saved(), [], 'an already cancelled subscription is forgotten');
    assert.deepEqual(JSON.parse(app.window.localStorage.getItem('Post2PushTokens')), ['client', 'sub-alerts']);
    assert.equal(app.window.document.getElementById('feedback').dataset.kind, 'success');
    assert.equal(app.iconRequests.filter(name => name === 'News').length, 1, 'logos are cached per page');
});

test('receiver renders notification content as text, safe links, individual removal and clear-all', async t => {
    const app = browser(t);
    const api = app.window.Post2Push;
    await api.history('add', { ...api.message({ ...payload, title: '<img src=x onerror=alert(1)>', body: '<script>bad</script>' }), id: 'one', receivedAt: Date.now() });
    await api.history('add', { ...api.message(payload), id: 'two', receivedAt: Date.now() });
    app.window.dispatchEvent(new app.window.Event('pageshow'));
    await until(() => app.window.document.querySelectorAll('.notification').length === 2);
    assert.equal(app.window.document.querySelector('#history h3 img'), null);
    assert.equal(app.window.document.querySelector('#history script'), null);
    const link = app.window.document.querySelector('#history .actions a');
    assert.equal(link.href, 'https://example.org/details');
    assert.equal(link.rel, 'noopener noreferrer');
    link.focus();
    app.window.dispatchEvent(new app.window.Event('pageshow'));
    await app.historySettled();
    assert.equal(app.window.document.querySelector('#history .actions a'), link);
    assert.equal(app.window.document.activeElement, link);
    app.window.document.querySelector('.notification .remove').click();
    await app.settled();
    assert.equal(app.window.document.querySelectorAll('.notification').length, 1);
    app.window.document.getElementById('clear').click();
    await app.settled();
    assert.equal(app.window.document.querySelectorAll('.notification').length, 0);
    assert.equal(app.window.document.getElementById('empty').hidden, false);
    assert.equal((await api.history('list')).length, 0);
});

test('link builder round-trips private parameters without submitting or requesting permission', async t => {
    const app = browser(t);
    app.value('channel', 'News');
    app.value('secret', 'a&b=#');
    app.window.document.getElementById('make-link').click();
    await app.settled();
    const link = new URL(app.window.document.getElementById('subscription-link').value);
    assert.equal(link.search, '');
    assert.equal(new URLSearchParams(link.hash.slice(1)).has('icon'), false);
    assert.deepEqual(plain(app.window.Post2Push.subscriptionLink(link.search, link.hash)), { name: 'News', secret: 'a&b=#' });

    test('a failed refresh after history deletion is not overwritten with success feedback', async t => {
        const app = browser(t);
        const api = app.window.Post2Push;
        await api.history('add', { ...api.message(payload), id: 'one', receivedAt: Date.now() });
        app.window.dispatchEvent(new app.window.Event('pageshow'));
        await until(() => app.window.document.querySelectorAll('.notification').length === 1);
        const original = api.history;
        api.history = async (operation, ...args) => {
            if (operation === 'list') throw new app.window.Error('Storage unavailable');
            return original(operation, ...args);
        };
        app.window.document.querySelector('.notification .remove').click();
        await app.settled();
        assert.equal(app.window.document.getElementById('feedback').dataset.kind, 'error');
        assert.match(app.window.document.getElementById('feedback').textContent, /Storage unavailable/);
    });
    assert.equal(app.calls.length, 0);
    assert.equal(app.counts().permissionRequests, 0);
});

test('API helper create/post operations do not initialize push and preserve API field names', async t => {
    const app = browser(t, { path: 'index.html', permission: 'denied', request: () => json({ Message: 'Done', PushSecret: 'generated' }, 201) });
    app.value('create-channel', 'NewChannel');
    app.value('creation-secret', 'admin');
    app.submit('create-form');
    await app.settled();
    assert.equal(app.calls[0].body.Name, 'NewChannel');
    assert.equal(app.calls[0].body.ChannelCreationSecret, 'admin');
    assert.match(app.window.document.getElementById('create-result').textContent, /generated/);
    app.value('post-channel', 'NewChannel');
    app.value('push-secret', 'push');
    app.value('post-title', 'Title');
    app.window.document.getElementById('post-body').value = 'Body';
    app.submit('post-form');
    await app.settled();
    assert.deepEqual(app.calls[1].body, { PushSecret: 'push', MessageTitle: 'Title', MessageContent: 'Body', MessageIsPersistent: false, ActionUrl: '' });
    assert.equal(app.counts().permissionRequests, 0);
    assert.equal(app.counts().subscriptionReads, 0);
});
