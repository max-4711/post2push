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
