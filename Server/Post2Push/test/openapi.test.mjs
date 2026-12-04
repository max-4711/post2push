import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { generateSpecification, validateSpecification } from '../scripts/openapi.mjs';

const require = createRequire(import.meta.url);
const { createApp } = require('../dist/application.js');
const routers = {
    '': require('../dist/routes/base.js').createBaseRouter,
    '/channels': require('../dist/routes/channels.js').createChannelRouter,
    '/clients': require('../dist/routes/clients.js').createClientRouter,
    '/subscriptions': require('../dist/routes/subscriptions.js').createSubscriptionRouter,
    '/metrics': require('../dist/routes/metrics.js').createMetricsRouter,
    '/manage': deps => {
        const unused = () => { throw new Error('Documentation inspection must not invoke OIDC'); };
        return require('../dist/routes/management.js').createManagementRouter(deps, {
            login: unused, callback: unused, requireAdmin: unused, logout: unused
        });
    }
};

const dependencies = {
    activity: { management: false, logging: false, metricsToken: 'docs-only' },
    config: { channelcreationsecret: 'secret', applicationUrl: 'push.example.com/p2p', baseRoute: '/p2p' },
    database: { query: async () => { throw new Error('No database in documentation tests'); } },
    sendPush: async () => {}
};

/** Lists every method/path registered on the routers, in OpenAPI path notation. */
function registeredOperations() {
    return Object.entries(routers).flatMap(([prefix, createRouter]) =>
        createRouter(dependencies).stack
            .filter(layer => layer.route)
            .flatMap(layer => Object.keys(layer.route.methods).map(method => ({
                method,
                path: (prefix + layer.route.path.replace(/\/$/, '')).replace(/:(\w+)/g, '{$1}') || '/'
            }))));
}

test('the generated OpenAPI document is valid', async () => {
    await validateSpecification(generateSpecification());
});

test('every documented operation exists and every undocumented route only rejects requests', async t => {
    const specification = generateSpecification();
    const registered = registeredOperations();
    for (const [path, operations] of Object.entries(specification.paths)) {
        for (const method of Object.keys(operations)) {
            assert(registered.some(r => r.path === path && r.method === method), `${method.toUpperCase()} ${path} is documented but not implemented`);
        }
    }

    const server = createApp(dependencies).listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    for (const { method, path } of registered) {
        if (specification.paths[path]?.[method] !== undefined) {
            continue;
        }
        const url = `http://127.0.0.1:${server.address().port}/p2p${path.replace(/\{\w+\}/g, 'x')}`;
        const response = await fetch(url, { method: method.toUpperCase() });
        assert([405, 501].includes(response.status), `${method.toUpperCase()} ${path} is implemented but not documented`);
    }
});

test('public reference states the API contract version, not the software release', () => {
    const { version } = require('../package.json');
    const specification = generateSpecification();
    assert.equal(specification.info.version, 'v1');
    assert(!JSON.stringify(specification).includes(`"${version}"`));
});
