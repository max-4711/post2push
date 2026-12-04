import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { configurePublicFile, publicConfiguration } from './package.mjs';

const require = createRequire(import.meta.url);
const AppConfig = require('../dist/config/app.config.js');
const DbConfig = require('../dist/config/db.config.js');
const configuration = {
    APP_URL: 'push.example.com/notifications',
    BASE_ROUTE: 'notifications',
    VAPID_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url')
};

test('activity collection, OIDC administration, and scraping require independent explicit settings', t => {
    t.mock.property(process, 'env', {
        ...configuration, CHANNEL_CREATION_SECRET: 'test', VAPID_PRIVATE_KEY: 'test', VAPID_CONTACT_INFO: 'test@example.com'
    });
    assert.deepEqual(new AppConfig().activity, { management: false, logging: false, metricsToken: undefined });
    process.env.NOTIFICATION_LOG_ENABLED = 'true';
    assert.equal(new AppConfig().activity.logging, true);
    assert.equal(new AppConfig().adminAuth, undefined);
    process.env.METRICS_BEARER_TOKEN = 'short';
    assert.throws(() => new AppConfig(), /METRICS_BEARER_TOKEN/);
    process.env.METRICS_BEARER_TOKEN = 'f'.repeat(64);
    assert.equal(new AppConfig().activity.metricsToken, process.env.METRICS_BEARER_TOKEN);
    process.env.MANAGEMENT_ENABLED = 'yes';
    assert.throws(() => new AppConfig(), /MANAGEMENT_ENABLED/);
    process.env.MANAGEMENT_ENABLED = 'true';
    assert.throws(() => new AppConfig(), /OIDC_ISSUER/);
});

test('public settings configure URLs, service worker scope and manifest consistently', () => {
    const values = publicConfiguration(configuration);
    assert.equal(configurePublicFile('client.js',
        "'PIPELINE_INSERT_PUBLICVAPIDKEY'; 'https://PIPELINE_INSERT_APP_URL'; '/post2push/public/'",
        values), `'${values.VAPID_PUBLIC_KEY}'; 'https://push.example.com/notifications'; '/notifications/public/'`);
    assert.equal(JSON.parse(configurePublicFile('manifest.json',
        '{"id":"/post2push/public/","start_url":"./subscribe.html"}', values)).id, '/notifications/public/');
});

test('packaging rejects unsafe, missing, inconsistent or unresolved public settings', () => {
    for (const overrides of [
        { APP_URL: '' }, { APP_URL: "push.example.com/notifications'" },
        { APP_URL: 'user:password@push.example.com/notifications' },
        { APP_URL: 'push.example.com/other' }, { BASE_ROUTE: '/notifications' },
        { VAPID_PUBLIC_KEY: 'not-a-key' }
    ]) {
        assert.throws(() => publicConfiguration({ ...configuration, ...overrides }));
    }
    assert.throws(() => configurePublicFile('client.js', 'PIPELINE_INSERT_SECRET', configuration));
});

test('server configuration loads runtime secrets literally and fails on missing values', () => {
    const environment = {
        ...configuration,
        CHANNEL_CREATION_SECRET: "test'&\\secret",
        VAPID_PRIVATE_KEY: 'test-private-key',
        VAPID_CONTACT_INFO: 'admin@example.com',
        DATABASE_NAME: 'post2push',
        DATABASE_USER: 'post2push',
        DATABASE_PASSWORD: "test'&\\password"
    };
    const original = { ...process.env };
    try {
        Object.assign(process.env, environment);
        delete process.env.DATABASE_HOST;
        delete process.env.DATABASE_PORT;
        assert.equal(new AppConfig().channelcreationsecret, environment.CHANNEL_CREATION_SECRET);
        assert.equal(new AppConfig().baseRoute, '/notifications');
        assert.equal(new AppConfig().vapidContactInfo, 'mailto:admin@example.com');
        assert.equal(new DbConfig().password, environment.DATABASE_PASSWORD);
        assert.equal(new DbConfig().host, 'localhost');
        assert.equal(new DbConfig().port, 3306);
        Object.assign(process.env, { DATABASE_HOST: 'db', DATABASE_PORT: '3307' });
        assert.equal(new DbConfig().host, 'db');
        assert.equal(new DbConfig().port, 3307);
        for (const port of ['0', '65536', '33o6', '-1']) {
            process.env.DATABASE_PORT = port;
            assert.throws(() => new DbConfig(), /Invalid port in environment variable: DATABASE_PORT/);
        }
        process.env.DATABASE_PORT = '3306';
        delete process.env.VAPID_PRIVATE_KEY;
        assert.throws(() => new AppConfig(), /Missing required environment variable: VAPID_PRIVATE_KEY/);
        process.env.DATABASE_PASSWORD = ' ';
        assert.throws(() => new DbConfig(), /Missing required environment variable: DATABASE_PASSWORD/);
    } finally {
        for (const name of [...Object.keys(environment), 'DATABASE_HOST', 'DATABASE_PORT']) {
            if (original[name] === undefined) delete process.env[name];
            else process.env[name] = original[name];
        }
    }
});

test('push service hosts default to browser services and accept custom hosts, wildcards and "*"', () => {
    const { defaultPushServiceHosts, parsePushServiceHosts } = require('../dist/config/push-services.js');
    assert.deepEqual(parsePushServiceHosts('default'), defaultPushServiceHosts);
    assert.deepEqual(parsePushServiceHosts(' default , Push.Example.com:8443,*.example.org '),
        [...defaultPushServiceHosts, 'push.example.com:8443', '*.example.org']);
    assert.deepEqual(parsePushServiceHosts('push.example.com:443'), ['push.example.com']);
    assert.deepEqual(parsePushServiceHosts('*'), ['*']);
    for (const invalid of ['', ' , ', 'https://push.example.com', 'push.example.com/path', '*example.com', 'push.example.com:70000']) {
        assert.throws(() => parsePushServiceHosts(invalid), /PUSH_SERVICE_HOSTS/, invalid);
    }
});

test('push service hosts and proxy trust are read from the environment', () => {
    const names = ['CHANNEL_CREATION_SECRET', 'VAPID_PRIVATE_KEY', 'VAPID_CONTACT_INFO', 'PUSH_SERVICE_HOSTS', 'TRUST_PROXY', ...Object.keys(configuration)];
    const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
    try {
        Object.assign(process.env, configuration, { CHANNEL_CREATION_SECRET: 's', VAPID_PRIVATE_KEY: 'k', VAPID_CONTACT_INFO: 'a@example.com' });
        delete process.env.PUSH_SERVICE_HOSTS;
        delete process.env.TRUST_PROXY;
        assert(new AppConfig().pushServiceHosts.includes('fcm.googleapis.com'));
        assert.equal(new AppConfig().trustProxy, undefined);
        Object.assign(process.env, { PUSH_SERVICE_HOSTS: 'push.example.com', TRUST_PROXY: '1' });
        assert.deepEqual(new AppConfig().pushServiceHosts, ['push.example.com']);
        assert.equal(new AppConfig().trustProxy, 1);
        process.env.TRUST_PROXY = 'loopback, 10.0.0.0/8';
        assert.equal(new AppConfig().trustProxy, 'loopback, 10.0.0.0/8');
        process.env.PUSH_SERVICE_HOSTS = 'not a host';
        assert.throws(() => new AppConfig(), /Invalid push service host/);
    } finally {
        for (const name of names) {
            if (original[name] === undefined) delete process.env[name];
            else process.env[name] = original[name];
        }
    }
});
