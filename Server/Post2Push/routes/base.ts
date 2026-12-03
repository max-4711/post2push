/*
 * Base route: availability check and database maintenance.
 */
import express = require('express');
import type { WriteResult } from '../database';
import { asyncHandler, reject } from '../http/errors';
import { bodyOf } from '../http/validation';
import { purgeActivity } from '../telemetry';
import { authorizeChannelAdministration, RouteDependencies } from './shared';

export function createBaseRouter({ config, database }: RouteDependencies): express.Router {
    const router = express.Router();

    /**
     * @openapi
     * /:
     *   get:
     *     tags: [Service]
     *     summary: Check availability
     *     description: Indicates whether the service and its database connection are available.
     *     responses:
     *       '200':
     *         description: Service and database are operational.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.get('/', asyncHandler(async (_req, res) => {
        await database.query('SELECT 1');
        res.status(200).json({ Message: 'post2push api operational.' });
    }));

    router.post('/', reject(405, 'POST not allowed'));

    /**
     * @openapi
     * /:
     *   delete:
     *     tags: [Service]
     *     summary: Purge stale data
     *     description: |
     *       Deletes the following database entries:
     *       * Subscriptions of clients without activity for 3 years (activity: registration,
     *         update via `PUT /clients/{token}`, or a push notification accepted by the push service).
     *       * All subscriptions of the `TestChannel`.
     *       * Channels without a push for at least 365 days (and their subscriptions), except the
     *         `TestChannel`. A channel that was never pushed to counts as unused since its creation.
     *       * Clients without subscriptions whose last activity is more than one day ago.
     *       * Delivery-disabled clients without activity for 365 days, including their subscriptions.
     *       * Optional activity minute counts and individual push logs older than seven days.
     *         Cumulative Prometheus counters are retained.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/ChannelAdministration'
     *     responses:
     *       '200':
     *         description: Purge completed; the message contains the number of deleted rows.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.delete('/', asyncHandler(async (req, res) => {
        authorizeChannelAdministration(bodyOf(req), config);

        // A client's modification_timestamp records its last activity: registration, update, or accepted push.
        const subscriptions = await database.query<WriteResult>(
            "DELETE s FROM subscription s INNER JOIN client c ON c.token = s.client_token WHERE c.modification_timestamp < (NOW() - INTERVAL 1095 DAY) OR s.channel_name = 'TestChannel'");
        const channels = await database.query<WriteResult>(
            "DELETE FROM channel WHERE (last_push_timestamp < (NOW() - INTERVAL 365 DAY) OR (last_push_timestamp IS NULL AND creation_timestamp < (NOW() - INTERVAL 365 DAY))) AND name <> 'TestChannel'");
        const clients = await database.query<WriteResult>(
            'DELETE FROM client WHERE (delivery_disabled = 1 AND modification_timestamp < (NOW() - INTERVAL 365 DAY)) OR (NOT EXISTS (SELECT token FROM subscription WHERE subscription.client_token = client.token) AND client.modification_timestamp < (NOW() - INTERVAL 1 DAY))');

        const total = subscriptions.affectedRows + channels.affectedRows + clients.affectedRows + await purgeActivity(database);
        res.status(200).json({ Message: total + ' database rows purged.' });
    }));

    return router;
}
