/*
 * /subscriptions/...
 */
import express = require('express');
import { DatabaseError, WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, optionalString, requiredString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken, secretsEqual } from '../helpers/tokens';
import { NotificationPayload, sendInBackground } from '../push';
import { disableExpiredClient, publicAssetUrl, RouteConfig, RouteDependencies } from './shared';

const confirmationTtlSeconds = 3600;

interface ClientRow {
    delivery_details: string;
    delivery_disabled: number;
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

    router.get('/', reject(405, 'GET not allowed.'));

    /**
     * @openapi
     * /subscriptions:
     *   delete:
     *     tags: [Subscriptions]
     *     summary: Delete the subscription of a client to a channel
     *     description: |
     *       Alternative to `DELETE /subscriptions/{token}` for clients that know their client token but not the
     *       subscription token. Returns the deleted subscription token so clients can discard it.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [ChannelName, ClientToken]
     *             properties:
     *               ChannelName:
     *                 type: string
     *               ClientToken:
     *                 type: string
     *     responses:
     *       '200':
     *         description: Subscription deleted.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/SubscriptionToken'
     *       '400':
     *         $ref: '#/components/responses/BadRequest'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '410':
     *         description: The client is not (anymore) subscribed to the channel.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.delete('/', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const body = bodyOf(req);
        const channelName = requiredString(body, 'ChannelName', 400, 'Missing ChannelName');
        const clientToken = requiredString(body, 'ClientToken', 400, 'Missing ClientToken');

        const [subscription] = await database.query<{ token: string }[]>(
            'SELECT token FROM subscription WHERE channel_name = ? AND client_token = ?', [channelName, clientToken]);
        const missing = new HttpError(410, 'Unable to delete subscription, because it does not exist (anymore)');
        if (subscription === undefined) throw missing;
        const result = await database.query<WriteResult>('DELETE FROM subscription WHERE token = ?', [subscription.token]);
        if (result.affectedRows === 0) throw missing;
        res.status(200).json({ Message: 'Subscription successfully deleted.', SubscriptionToken: subscription.token });
    }));

    /**
     * @openapi
     * /subscriptions:
     *   post:
     *     tags: [Subscriptions]
     *     summary: Subscribe a client to a channel
     *     description: |
     *       If the client already subscribed the channel, the existing subscription token is returned.
     *       In both cases a confirmation notification is sent to the client in the background unless
     *       delivery is disabled. A provider HTTP 404/410 disables delivery without removing subscriptions
     *       or refreshing client activity; `PUT /clients/{token}` re-enables delivery.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [ChannelName, ClientToken]
     *             properties:
     *               ChannelName:
     *                 type: string
     *               ClientToken:
     *                 type: string
     *               ChannelSubscriptionSecret:
     *                 type: string
     *                 description: Required if the channel was created with a subscription secret.
     *     responses:
     *       '200':
     *         description: The subscription already exists.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/SubscriptionToken'
     *       '201':
     *         description: Subscription created.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/SubscriptionToken'
     *       '400':
     *         description: Missing or invalid parameter, or the channel or client does not exist.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     * components:
     *   schemas:
     *     SubscriptionToken:
     *       type: object
     *       required: [Message, SubscriptionToken]
     *       properties:
     *         Message:
     *           type: string
     *         SubscriptionToken:
     *           type: string
     *           description: Token for deleting this subscription.
     */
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
                'SELECT delivery_details, delivery_disabled FROM client WHERE token = ?', [clientToken]);
            res.status(200).json({ Message: 'Subscription already present!', SubscriptionToken: existing.token });
            if (client !== undefined && client.delivery_disabled === 0) {
                void sendInBackground(sendPush, config.pushServiceHosts, client.delivery_details,
                    confirmation(config, 'Es funktioniert, du hast ' + channelName + ' abonniert. Wirklich.'),
                    { TTL: confirmationTtlSeconds }).then(async result => {
                        if (result.expired[0]) {
                            try {
                                await disableExpiredClient(database, clientToken, client.delivery_details);
                            }
                            catch (error) {
                                console.error('Unable to disable expired push client:', error);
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
            'SELECT delivery_details, delivery_disabled FROM client WHERE token = ?', [clientToken]);
        if (client === undefined) {
            throw new HttpError(400, 'Client not existing');
        }

        const subscriptionToken = generateToken(45);
        try {
            await database.query<WriteResult>(
                'INSERT INTO subscription (token, channel_name, client_token) VALUES (?, ?, ?)',
                [subscriptionToken, channelName, clientToken]);
        }
        catch (error) {
            if (!(error instanceof DatabaseError && error.isDuplicateKey)) {
                throw error;
            }
            // A concurrent request created the subscription (and sends its confirmation).
            const [concurrent] = await database.query<{ token: string }[]>(
                'SELECT token FROM subscription WHERE channel_name = ? AND client_token = ?', [channelName, clientToken]);
            if (concurrent === undefined) {
                throw error;
            }
            res.status(200).json({ Message: 'Subscription already present!', SubscriptionToken: concurrent.token });
            return;
        }

        res.status(201).json({ Message: 'Subscription created', SubscriptionToken: subscriptionToken });
        if (client.delivery_disabled !== 0) {
            return;
        }
        void sendInBackground(sendPush, config.pushServiceHosts, client.delivery_details,
            confirmation(config, 'Es funktioniert, du hast ' + channelName + ' abonniert.'),
            { TTL: confirmationTtlSeconds }).then(async result => {
                if (result.expired[0]) {
                    try {
                        await disableExpiredClient(database, clientToken, client.delivery_details);
                    }
                    catch (error) {
                        console.error('Unable to disable expired push client:', error);
                    }
                }
            });
    }));

    router.post('/:token', reject(501, 'POST not allowed.'));
    router.get('/:token', reject(405, 'GET not allowed.'));

    /**
     * @openapi
     * /subscriptions/{token}:
     *   delete:
     *     tags: [Subscriptions]
     *     summary: Delete a subscription
     *     parameters:
     *       - name: token
     *         in: path
     *         required: true
     *         description: Token identifying the subscription.
     *         schema:
     *           type: string
     *     responses:
     *       '200':
     *         description: Subscription deleted.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '410':
     *         description: The subscription does not exist (anymore).
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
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
