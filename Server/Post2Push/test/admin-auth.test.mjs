import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAdminAuth } from '../dist/http/admin-auth.js';
import { readAdminAuthConfig } from '../dist/config/admin-auth.js';
import { errorHandler } from '../dist/http/errors.js';

const issuer = 'https://auth.example';
const origin = 'https://push.example:8443';
const root = '/p2p/manage';
const config = { issuer, clientId: 'broker', clientSecret: 'test-secret', adminGroup: 'PushAdmins', callbackUrl: origin + root + '/callback' };
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

test('reads mandatory OIDC settings and constructs an HTTPS callback under APP_URL', t => {
    const env = { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: config.clientId, OIDC_CLIENT_SECRET: config.clientSecret, OIDC_ADMIN_GROUP: config.adminGroup };
    t.mock.property(process, 'env', { ...process.env, ...env });
    assert.equal(readAdminAuthConfig('push.example:8443/p2p/').callbackUrl, config.callbackUrl);
    for (const [key, value] of Object.entries(env)) {
        delete process.env[key];
        assert.throws(() => readAdminAuthConfig('push.example'), new RegExp(key));
        process.env[key] = value;
    }
    process.env.OIDC_ISSUER = 'http://auth.example';
    assert.throws(() => readAdminAuthConfig('push.example'), /HTTPS/);
});

async function setup(t) {
    const realFetch = globalThis.fetch;
    const profile = { groups: [config.adminGroup], sub: 'user' };
    const overrides = {};
    let challenge, nonce;
    // Replace only the HTTPS issuer transport. Discovery, code exchange, JWT and UserInfo validation are real.
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, issuer);
        switch (url.pathname) {
            case '/.well-known/openid-configuration':
                return Response.json({
                    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
                    jwks_uri: issuer + '/keys', userinfo_endpoint: issuer + '/userinfo'
                });
            case '/keys':
                return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'one' }] });
            case '/token': {
                const authorization = new Headers(init.headers).get('authorization');
                assert.match(authorization, /^Basic /);
                assert.equal(decodeURIComponent(Buffer.from(authorization.slice(6), 'base64').toString()), 'broker:test-secret');
                assert.equal(init.body.get('redirect_uri'), config.callbackUrl);
                assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), challenge);
                const now = Math.floor(Date.now() / 1000);
                const jwt = [
                    { alg: 'RS256', kid: 'one' },
                    { iss: issuer, aud: config.clientId, sub: 'user', iat: now, exp: now + 300, nonce, ...overrides.claims }
                ].map(obj => Buffer.from(JSON.stringify(obj)).toString('base64url')).join('.');
                const signature = sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url');
                return Response.json({ token_type: 'Bearer', access_token: 'for-userinfo', id_token: jwt + '.' + (overrides.badSignature ? 'AAA' : signature) });
            }
            case '/userinfo':
                assert.equal(new Headers(init.headers).get('authorization'), 'Bearer for-userinfo');
                return Response.json(profile);
            default: throw new Error('Unexpected issuer endpoint.');
        }
    });
    const auth = createAdminAuth(config);
    const app = express();
    const router = express.Router();
    router.get('/login', auth.login);
    router.get('/callback', auth.callback);
    router.all('/logout', auth.logout);
    router.use(auth.requireAdmin);
    router.all(['/', '/data'], (_req, res) => res.sendStatus(200));
    app.use(root, router);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const request = (path, method = 'GET', headers = {}) => realFetch(`http://127.0.0.1:${server.address().port}${root}${path}`, {
        method, headers, redirect: 'manual'
    });
    const start = async () => {
        const res = await request('/login');
        assert.equal(res.status, 302);
        const location = new URL(res.headers.get('location'));
        const params = location.searchParams;
        assert.equal(location.origin + location.pathname, issuer + '/authorize');
        assert.equal(params.get('redirect_uri'), config.callbackUrl);
        assert.equal(params.get('scope'), 'openid groups');
        assert.equal(params.get('response_type'), 'code');
        assert.equal(params.get('code_challenge_method'), 'S256');
        challenge = params.get('code_challenge');
        nonce = params.get('nonce');
        assert.ok(nonce);
        return { state: params.get('state'), cookie: res.headers.get('set-cookie').split(';')[0] };
    };
    const finish = ({ state, cookie }) => request(`/callback?code=example&state=${state}`, 'GET', { cookie });
    return { overrides, profile, request, start, finish };
}

test('direct OIDC login issues a scoped session; writes and logout require the configured Origin', async t => {
    const { request, start, finish } = await setup(t);
    const spoofed = { 'Remote-User': 'admin', 'Remote-Groups': config.adminGroup, 'X-Forwarded-Host': 'other.example' };
    assert.equal((await request('/', 'GET', spoofed)).headers.get('location'), root + '/login');
    assert.equal((await request('/data', 'GET', spoofed)).status, 401);
    const flow = await start();
    const res = await finish(flow);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), root + '/');
    assert.equal((await finish(flow)).status, 401);
    const session = res.headers.getSetCookie().find(value => value.startsWith('__Secure-p2p-admin-session='));
    for (const setting of [`Path=${root}`, 'Secure', 'HttpOnly', 'SameSite=Lax']) assert.ok(session.split('; ').includes(setting));
    assert.doesNotMatch(session, /Domain=/i);
    const headers = { cookie: session.split(';')[0] };
    assert.equal((await request('/data', 'GET', headers)).status, 200);
    assert.equal((await request('/data', 'POST', headers)).status, 403);
    assert.equal((await request('/data', 'DELETE', { ...headers, Origin: 'https://other.example', ...spoofed })).status, 403);
    assert.equal((await request('/logout', 'GET', headers)).status, 405);
    assert.equal((await request('/logout', 'POST', headers)).status, 403);
    assert.equal((await request('/data', 'DELETE', { ...headers, Origin: origin })).status, 200);
    assert.equal((await request('/logout', 'POST', { ...headers, Origin: origin })).status, 204);
    assert.equal((await request('/data', 'GET', headers)).status, 401);
});

test('accepts only an exact group in a valid claim for the authenticated subject', async t => {
    const { start, finish, profile, overrides } = await setup(t);
    for (const groups of [['pushadmins', 'PushAdminsExtra'], 'PushAdmins', undefined, [1, 'PushAdmins']]) {
        profile.groups = groups;
        assert.equal((await finish(await start())).status, 403);
    }
    profile.groups = [config.adminGroup];
    profile.sub = 'another-user';
    assert.equal((await finish(await start())).status, 401);
    overrides.claims = { groups: [config.adminGroup] };
    assert.equal((await finish(await start())).status, 302);
});

test('rejects mismatched state, nonce, issuer, audience, and signature without issuing a session', async t => {
    const { start, finish, overrides } = await setup(t);
    const flow = await start();
    assert.equal((await finish({ ...flow, state: 'wrong' })).status, 401);
    assert.equal((await finish(flow)).status, 401);
    for (const claims of [{ nonce: 'wrong' }, { iss: 'https://elsewhere.example' }, { aud: 'other' }]) {
        overrides.claims = claims;
        assert.equal((await finish(await start())).status, 401);
    }
    overrides.claims = {};
    overrides.badSignature = true;
    const res = await finish(await start());
    assert.equal(res.status, 401);
    assert.ok(!res.headers.getSetCookie().some(value => value.includes('admin-session=')));
});

test('enforces login and session expiration server-side even if a cookie is retained', async t => {
    const { request, start, finish } = await setup(t);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const stale = await start();
    now += 5 * 60_000;
    assert.equal((await finish(stale)).status, 401);
    const res = await finish(await start());
    assert.equal(res.status, 302);
    const cookie = res.headers.getSetCookie().find(s => s.startsWith('__Secure-p2p-admin-session=')).split(';')[0];
    now += 60 * 60_000;
    assert.equal((await request('/data', 'GET', { cookie })).status, 401);
});
