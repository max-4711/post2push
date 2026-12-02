/*
 * Base route: availability check and database maintenance.
 */
import express = require('express');
import type { WriteResult } from '../database';
import { asyncHandler, reject } from '../http/errors';
import { bodyOf } from '../http/validation';
import { authorizeChannelAdministration, RouteDependencies } from './shared';

export function createBaseRouter({ config, database }: RouteDependencies): express.Router {
    const router = express.Router();

    router.get('/', asyncHandler(async (_req, res) => {
        await database.query('SELECT 1');
        res.status(200).json({ Message: 'post2push api operational.' });
    }));

    router.post('/', reject(405, 'POST not allowed'));

    router.delete('/', asyncHandler(async (req, res) => {
        authorizeChannelAdministration(bodyOf(req), config);

        // A client's modification_timestamp records its last activity: registration, update, or accepted push.
        const subscriptions = await database.query<WriteResult>(
            "DELETE s FROM subscription s INNER JOIN client c ON c.token = s.client_token WHERE c.modification_timestamp < (NOW() - INTERVAL 1095 DAY) OR s.channel_name = 'TestChannel'");
        const channels = await database.query<WriteResult>(
            "DELETE FROM channel WHERE (last_push_timestamp < (NOW() - INTERVAL 365 DAY) OR (last_push_timestamp IS NULL AND creation_timestamp < (NOW() - INTERVAL 365 DAY))) AND name <> 'TestChannel'");
        const clients = await database.query<WriteResult>(
            'DELETE FROM client WHERE NOT EXISTS (SELECT token FROM subscription WHERE subscription.client_token = client.token) AND client.modification_timestamp < (NOW() - INTERVAL 1 DAY)');

        const total = subscriptions.affectedRows + channels.affectedRows + clients.affectedRows;
        res.status(200).json({ Message: total + ' database rows purged.' });
    }));

    return router;
}
