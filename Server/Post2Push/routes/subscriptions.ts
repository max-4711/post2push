/*
 * /subscriptions/...
 */
import express = require('express');
import type { WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, optionalString, requiredString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken, secretsEqual } from '../helpers/tokens';
import { NotificationPayload, sendInBackground } from '../push';
import { publicAssetUrl, removeExpiredClient, RouteConfig, RouteDependencies } from './shared';

const confirmationTtlSeconds = 3600;

interface ClientRow {
    delivery_details: string;
}

function confirmation(config: RouteConfig, body: string): NotificationPayload {
    return {
        title: 'Pling!',
        body,
        icon: publicAssetUrl(config, 'success.png'),
        timestamp: Date.now(),
        badge: publicAssetUrl(config, 'badge.png')
    };
}

export function createSubscriptionRouter({ config, database, sendPush }: RouteDependencies): express.Router {
    const router = express.Router();

    router.delete('/', reject(405, 'DELETE not allowed.'));
    router.get('/', reject(405, 'GET not allowed.'));

    router.post('/', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const body = bodyOf(req);
        const channelName = requiredString(body, 'ChannelName', 400, 'Missing ChannelName');
        const clientToken = requiredString(body, 'ClientToken', 400, 'Missing ClientToken');
        const subscriptionSecret = optionalString(body, 'ChannelSubscriptionSecret');

        const [existing] = await database.query<{ token: string }[]>(
            'SELECT token FROM subscription WHERE channel_name = ? AND client_token = ?', [channelName, clientToken]);
        if (existing !== undefined) {
            const [client] = await database.query<ClientRow[]>(
                'SELECT delivery_details FROM client WHERE token = ?', [clientToken]);
            res.status(200).json({ Message: 'Subscription already present!', SubscriptionToken: existing.token });
            if (client !== undefined) {
                void sendInBackground(sendPush, client.delivery_details,
                    confirmation(config, 'Es funktioniert, du hast ' + channelName + ' abonniert. Wirklich.'),
                    { TTL: confirmationTtlSeconds }).then(async result => {
                        if (result.expired[0]) {
                            try {
                                await removeExpiredClient(database, clientToken, client.delivery_details);
                            }
                            catch (error) {
                                console.error('Unable to remove expired push client:', error);
                            }
                        }
                    });
            }
            return;
        }

        const [channel] = await database.query<{ subscription_secret: string | null }[]>(
            'SELECT subscription_secret FROM channel WHERE name = ?', [channelName]);
        if (channel === undefined) {
            throw new HttpError(400, 'Channel not existing');
        }
        const requiredSecret = channel.subscription_secret;
        if (requiredSecret !== null && requiredSecret !== '' &&
            (subscriptionSecret === undefined || !secretsEqual(subscriptionSecret, requiredSecret))) {
            throw new HttpError(401, 'Invalid ChannelSubscriptionSecret');
        }

        const [client] = await database.query<ClientRow[]>(
            'SELECT delivery_details FROM client WHERE token = ?', [clientToken]);
        if (client === undefined) {
            throw new HttpError(400, 'Client not existing');
        }

        const subscriptionToken = generateToken(45);
        await database.query<WriteResult>(
            'INSERT INTO subscription (token, channel_name, client_token) VALUES (?, ?, ?)',
            [subscriptionToken, channelName, clientToken]);

        res.status(201).json({ Message: 'Subscription created', SubscriptionToken: subscriptionToken });
        void sendInBackground(sendPush, client.delivery_details,
            confirmation(config, 'Es funktioniert, du hast ' + channelName + ' abonniert.'),
            { TTL: confirmationTtlSeconds }).then(async result => {
                if (result.expired[0]) {
                    try {
                        await removeExpiredClient(database, clientToken, client.delivery_details);
                    }
                    catch (error) {
                        console.error('Unable to remove expired push client:', error);
                    }
                }
            });
    }));

    router.post('/:token', reject(501, 'POST not allowed.'));
    router.get('/:token', reject(405, 'GET not allowed.'));

    router.delete('/:token', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const result = await database.query<WriteResult>('DELETE FROM subscription WHERE token = ?', [token]);
        if (result.affectedRows === 0) {
            throw new HttpError(410, 'Unable to delete subscription, because it is already deleted');
        }
        res.status(200).json({ Message: 'Subscription successfully deleted.' });
    }));

    return router;
}
