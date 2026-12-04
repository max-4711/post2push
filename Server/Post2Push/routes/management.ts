import express = require('express');
import fs = require('node:fs');
import path = require('node:path');
import type { WriteResult } from '../database';
import type { createAdminAuth } from '../http/admin-auth';
import { asyncHandler, HttpError } from '../http/errors';
import { bodyOf, optionalString, requireJsonContent, routeParameter } from '../http/validation';
import { requireMaximumLength, requireWebUrl, RouteDependencies } from './shared';
import { activitySummary, notificationPage } from '../telemetry';

function windowHours(value: unknown): number {
    if (value === '1h') return 1;
    if (value === undefined || value === '24h') return 24;
    if (value === '7d') return 168;
    throw new HttpError(400, 'window must be 1h, 24h or 7d');
}

function cursor(value: unknown, pattern: RegExp): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !pattern.test(value)) throw new HttpError(400, 'Invalid cursor');
    return value;
}

/** Reads the release version from the deployed package metadata (dist root in packages and containers, project root in development). */
function deployedVersion(): string | null {
    for (const file of ['../package.json', '../../package.json']) {
        try {
            const metadata: unknown = JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'));
            if (typeof metadata === 'object' && metadata !== null && 'version' in metadata && typeof metadata.version === 'string') {
                return metadata.version;
            }
        } catch {
            // Try the next location.
        }
    }
    return null;
}

const pageSize = 50;
function page<T>(items: T[], key: (item: T) => string) {
    const rows = items.slice(0, pageSize);
    const last = rows.at(-1);
    return { rows, next: items.length > pageSize && last !== undefined ? key(last) : null };
}

export function createManagementRouter({ database, activity, config }: RouteDependencies, auth: ReturnType<typeof createAdminAuth>): express.Router {
    const router = express.Router();
    const version = deployedVersion();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
        next();
    });

    /**
     * @openapi
     * /manage/login:
     *   get:
     *     tags: [Management]
     *     summary: Start administrator OIDC login
     *     responses:
     *       '302': { description: Redirect to the configured identity provider. }
     */
    router.get('/login', auth.login);

    /**
     * @openapi
     * /manage/callback:
     *   get:
     *     tags: [Management]
     *     summary: Complete the OIDC authorization code flow and check administrator group membership
     *     responses:
     *       '302': { description: Session established; redirect to management. }
     *       '403': { description: Administrator group required. }
     */
    router.get('/callback', auth.callback);
    router.use(auth.requireAdmin);

    /**
     * @openapi
     * /manage/logout:
     *   post:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: End the local administrator session
     *     responses:
     *       '204': { description: Signed out. }
     */
    router.post('/logout', auth.logout);

    /**
     * @openapi
     * /manage:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Open the optional administrator dashboard
     *     responses:
     *       '200': { description: Management page. }
     *       '302': { description: Redirect to login or canonical dashboard path. }
     */
    router.get('/', (req, res) => {
        if (!req.originalUrl.split('?')[0]?.endsWith('/')) res.redirect(config.baseRoute + '/manage/');
        else res.sendFile(path.join(__dirname, '../management/index.html'));
    });

    /**
     * @openapi
     * /manage/ui.js:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Load the management page script
     *     responses:
     *       '200': { description: Dashboard JavaScript. }
     */
    router.get('/ui.js', (_req, res) => res.sendFile(path.join(__dirname, '../management/ui.js')));

    /**
     * @openapi
     * /manage/version:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Show the deployed broker version
     *     responses:
     *       '200':
     *         description: Version from the deployed package metadata; null if it cannot be read.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [version]
     *               properties:
     *                 version: { type: [string, 'null'] }
     */
    router.get('/version', (_req, res) => {
        res.json({ version });
    });

    /**
     * @openapi
     * /manage/activity:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Count completed channel pushes and provider outcomes for the selected window
     *     parameters: [{$ref: '#/components/parameters/AdminWindow'}]
     *     responses:
     *       '200': { description: 'Pushes, accepted and failed recipient counts, and whether title logging is enabled.' }
     */
    router.get('/activity', asyncHandler(async (req, res) => {
        res.json({ ...await activitySummary(database, windowHours(req.query.window)), logging: activity?.logging === true });
    }));

    /**
     * @openapi
     * /manage/notifications:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Page through title-only logs, newest first
     *     parameters:
     *       - $ref: '#/components/parameters/AdminWindow'
     *       - { name: before, in: query, schema: { type: string }, description: Exclusive log ID from the previous page. }
     *     responses:
     *       '200': { description: Log rows and next cursor (null on the last page). }
     *       '404': { description: Logging disabled. }
     */
    router.get('/notifications', asyncHandler(async (req, res) => {
        if (!activity?.logging) throw new HttpError(404, 'Notification logging is disabled');
        res.json(await notificationPage(database, windowHours(req.query.window), cursor(req.query.before, /^[1-9]\d{0,19}$/)));
    }));

    /**
     * @openapi
     * /manage/channels:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: List channels without reading credentials (see the credentials operation)
     *     parameters:
     *       - { name: after, in: query, schema: { type: string }, description: Exclusive channel-name cursor. }
     *     responses:
     *       '200': { description: Up to 50 channel names and icons plus next cursor. }
     */
    router.get('/channels', asyncHandler(async (req, res) => {
        const after = cursor(req.query.after, /^[A-Za-z0-9]{1,50}$/);
        const rows = await database.query<{ name: string; icon: string | null }[]>(
            'SELECT name, icon_url AS icon FROM channel WHERE name > ? ORDER BY name LIMIT 51', [after ?? '']);
        res.json(page(rows, row => row.name));
    }));

    /**
     * @openapi
     * /manage/channels/{name}/credentials:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Reveal the channel's push secret and subscription secret on explicit request
     *     parameters: [{$ref: '#/components/parameters/AdminChannel'}]
     *     responses:
     *       '200':
     *         description: Channel credentials. SubscriptionSecret is null when anyone may subscribe.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [PushSecret, SubscriptionSecret]
     *               properties:
     *                 PushSecret: { type: string }
     *                 SubscriptionSecret: { type: [string, 'null'] }
     *       '404': { description: Channel not found. }
     */
    router.get('/channels/:name/credentials', asyncHandler(async (req, res) => {
        const rows = await database.query<{ push: string; subscription: string | null }[]>(
            'SELECT push_secret AS push, subscription_secret AS subscription FROM channel WHERE name = ?', [routeParameter(req, 'name')]);
        const row = rows[0];
        if (!row) throw new HttpError(404, 'Channel not found');
        res.json({ PushSecret: row.push, SubscriptionSecret: row.subscription });
    }));

    /**
     * @openapi
     * /manage/channels/{name}:
     *   patch:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Change only the supplied fields; empty or null clears a field
     *     parameters: [{$ref: '#/components/parameters/AdminChannel'}]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             minProperties: 1
     *             additionalProperties: false
     *             properties:
     *               IconUrl: { type: [string, 'null'], maxLength: 200 }
     *               SubscriptionSecret: { type: [string, 'null'], maxLength: 40 }
     *     responses:
     *       '204': { description: Channel updated. }
     *       '404': { description: Channel not found. }
     */
    router.patch('/channels/:name', express.json(), asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const body = bodyOf(req);
        if (!Object.keys(body).length || Object.keys(body).some(k => k !== 'IconUrl' && k !== 'SubscriptionSecret')) {
            throw new HttpError(400, 'Supply IconUrl or SubscriptionSecret');
        }
        const fields: string[] = [];
        const values: (string | null)[] = [];
        if ('IconUrl' in body) {
            const icon = optionalString(body, 'IconUrl');
            requireMaximumLength(icon, 200, 'IconUrl exceeds 200 characters');
            requireWebUrl(icon, 'IconUrl');
            fields.push('icon_url = ?');
            values.push(icon || null);
        }
        if ('SubscriptionSecret' in body) {
            const secret = optionalString(body, 'SubscriptionSecret');
            requireMaximumLength(secret, 40, 'SubscriptionSecret exceeds 40 characters');
            fields.push('subscription_secret = ?');
            values.push(secret || null);
        }
        const result = await database.query<WriteResult>('UPDATE channel SET ' + fields.join(', ') + ' WHERE name = ?',
            [...values, routeParameter(req, 'name')]);
        if (!result.affectedRows) throw new HttpError(404, 'Channel not found');
        res.sendStatus(204);
    }));

    /**
     * @openapi
     * /manage/channels/{name}:
     *   delete:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Delete a channel and all its memberships (except protected TestChannel)
     *     parameters: [{$ref: '#/components/parameters/AdminChannel'}]
     *     responses:
     *       '204': { description: Channel deleted. }
     *       '404': { description: No deletable channel with that name. }
     */
    router.delete('/channels/:name', asyncHandler(async (req, res) => {
        const result = await database.query<WriteResult>("DELETE FROM channel WHERE name = ? AND name <> 'TestChannel'", [routeParameter(req, 'name')]);
        if (!result.affectedRows) throw new HttpError(404, 'Channel not found or protected');
        res.sendStatus(204);
    }));

    /**
     * @openapi
     * /manage/channels/{name}/members:
     *   get:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: List memberships by opaque ID and optional client display name
     *     parameters:
     *       - $ref: '#/components/parameters/AdminChannel'
     *       - { name: after, in: query, schema: { type: string }, description: Exclusive membership ID. }
     *     responses:
     *       '200': { description: Up to 50 memberships plus next cursor. }
     */
    router.get('/channels/:name/members', asyncHandler(async (req, res) => {
        const after = cursor(req.query.after, /^[a-f0-9]{64}$/);
        const rows = await database.query<{ id: string; name: string | null }[]>(
            'SELECT SHA2(s.token, 256) AS id, c.name FROM subscription s JOIN client c ON c.token = s.client_token ' +
            'WHERE s.channel_name = ? AND SHA2(s.token, 256) > ? ORDER BY id LIMIT 51', [routeParameter(req, 'name'), after ?? '']);
        res.json(page(rows, row => row.id));
    }));

    /**
     * @openapi
     * /manage/channels/{name}/members/{id}:
     *   delete:
     *     tags: [Management]
     *     security: [{adminSession: []}]
     *     summary: Remove one membership, leaving the client and other memberships intact
     *     parameters:
     *       - $ref: '#/components/parameters/AdminChannel'
     *       - { name: id, in: path, required: true, schema: { type: string, pattern: '^[a-f0-9]{64}$' } }
     *     responses:
     *       '204': { description: Membership removed. }
     *       '404': { description: Membership not found in this channel. }
     */
    router.delete('/channels/:name/members/:id', asyncHandler(async (req, res) => {
        const id = cursor(routeParameter(req, 'id'), /^[a-f0-9]{64}$/);
        const result = await database.query<WriteResult>('DELETE FROM subscription WHERE channel_name = ? AND SHA2(token, 256) = ?',
            [routeParameter(req, 'name'), id]);
        if (!result.affectedRows) throw new HttpError(404, 'Membership not found');
        res.sendStatus(204);
    }));
    return router;
}
