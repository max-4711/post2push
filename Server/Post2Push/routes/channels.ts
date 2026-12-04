/*
 * /channels/...
 */
import express = require('express');
import { DatabaseError, WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, nonEmpty, optionalString, requiredString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken, secretsEqual } from '../helpers/tokens';
import { dispatch, maximumPayloadBytes, NotificationPayload } from '../push';
import { recordActivity } from '../telemetry';
import { authorizeChannelAdministration, disableExpiredClient, publicAssetUrl, requireMaximumLength, requireWebUrl, RouteDependencies } from './shared';

const channelNamePattern = /^[0-9a-zA-Z]+$/;
const defaultTtlMinutes = 3 * 24 * 60;
const maximumTtlMinutes = 28 * 24 * 60;

interface ChannelRow {
    name: string;
    push_secret: string;
    icon_url: string | null;
}

interface ReceiverRow {
    token: string;
    delivery_details: string;
}

function isPersistent(value: unknown): boolean {
    return value === true || value === 'true';
}

function ttlMinutes(value: unknown): number {
    return typeof value === 'number' && value > 0 && value <= maximumTtlMinutes ? value : defaultTtlMinutes;
}

export function createChannelRouter({ config, database, sendPush, activity }: RouteDependencies): express.Router {
    const router = express.Router();

    router.delete('/', reject(405, 'DELETE not allowed.'));
    router.get('/', reject(405, 'Not supported.'));

    /**
     * @openapi
     * /channels:
     *   post:
     *     tags: [Channels]
     *     summary: Create a channel
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             allOf:
     *               - $ref: '#/components/schemas/ChannelAdministration'
     *               - type: object
     *                 required: [Name]
     *                 properties:
     *                   Name:
     *                     type: string
     *                     maxLength: 50
     *                     pattern: '^[0-9a-zA-Z]+$'
     *                     description: Desired channel name, which also uniquely identifies the channel.
     *                   SubscriptionSecret:
     *                     type: string
     *                     maxLength: 40
     *                     description: Secret required to subscribe. Without it, anyone can subscribe.
     *                   IconUrl:
     *                     type: string
     *                     maxLength: 200
     *                     pattern: '^https?://'
     *                     description: Image shown in the channel's notifications (http or https URL).
     *     responses:
     *       '201':
     *         description: Channel created.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [Message, PushSecret]
     *               properties:
     *                 Message:
     *                   type: string
     *                 PushSecret:
     *                   type: string
     *                   description: Secret required to push messages to the channel. Store it; it cannot be retrieved later.
     *       '400':
     *         $ref: '#/components/responses/BadRequest'
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '403':
     *         description: The name contains characters other than a-z, A-Z and 0-9.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '409':
     *         description: A channel with this name already exists.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.post('/', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const body = bodyOf(req);
        const name = requiredString(body, 'Name', 400, 'Missing desired Name');
        authorizeChannelAdministration(body, config);
        requireMaximumLength(name, 50, 'Maximum supported length for channel name is 50 characters');
        if (!channelNamePattern.test(name)) {
            throw new HttpError(403, 'Name contains illegal characters, only a-Z and 0-9 are allowed');
        }
        const subscriptionSecret = optionalString(body, 'SubscriptionSecret');
        requireMaximumLength(subscriptionSecret, 40, 'Maximum supported length for subscription secret is 40 characters');
        const iconUrl = optionalString(body, 'IconUrl');
        requireMaximumLength(iconUrl, 200, 'Maximum supported length for icon URL is 200 characters');
        requireWebUrl(iconUrl, 'IconUrl');

        const pushSecret = generateToken(50);
        try {
            await database.query<WriteResult>(
                'INSERT INTO channel (name, push_secret, subscription_secret, icon_url) VALUES (?, ?, ?, ?)',
                [name, pushSecret, subscriptionSecret ?? null, iconUrl ?? null]);
        }
        catch (error) {
            if (error instanceof DatabaseError && error.isDuplicateKey) {
                throw new HttpError(409, 'Channel already exists');
            }
            throw error;
        }

        res.status(201).json({ Message: 'Channel created.', PushSecret: pushSecret });
    }));

    /**
     * @openapi
     * /channels/{name}/push:
     *   post:
     *     tags: [Channels]
     *     summary: Push a notification to all subscribers
     *     description: |
     *       Sends a notification to every delivery-enabled client subscribed to the channel and waits until all push
     *       services have responded. The counts only reflect acceptance by the push services, not
     *       delivery to devices. Clients accepted by their push service are marked as active. If a
     *       push service reports HTTP 404 or 410 for a client's endpoint, delivery is disabled without
     *       refreshing activity or removing subscriptions. `PUT /clients/{token}` re-enables delivery.
     *       Disabled clients are excluded from subsequent delivery attempts and response counts;
     *       other delivery failures keep delivery enabled. Clients whose endpoint
     *       host is not allowed (runtime variable `PUSH_SERVICE_HOSTS`) are not contacted and count as errors.
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         description: Name of the target push channel.
     *         schema:
     *           type: string
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [MessageTitle, MessageContent, PushSecret]
     *             properties:
     *               MessageTitle:
     *                 type: string
     *               MessageContent:
     *                 type: string
     *               PushSecret:
     *                 type: string
     *                 description: Secret returned on channel creation.
     *               MessageIsPersistent:
     *                 oneOf:
     *                   - type: boolean
     *                   - type: string
     *                     enum: ['true', 'false']
     *                 default: false
     *                 description: Keeps the notification visible until the user interacts with it. Not supported by all receivers.
     *               ActionUrl:
     *                 type: string
     *                 pattern: '^https?://'
     *                 description: Adds a "Details" button that opens this http or https URL. Not supported by all receivers.
     *               MessageTtl:
     *                 type: number
     *                 exclusiveMinimum: 0
     *                 maximum: 40320
     *                 default: 4320
     *                 description: Minutes the push service tries to deliver the notification while the receiver is offline. Out-of-range values fall back to the default.
     *               MessageTag:
     *                 type: string
     *                 description: Notifications with the same tag replace each other instead of stacking.
     *     responses:
     *       '200':
     *         description: Push notifications dispatched.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [Message, Total, Successful, Errors]
     *               properties:
     *                 Message:
     *                   type: string
     *                 Total:
     *                   type: integer
     *                   description: Number of delivery-enabled subscribed clients (disabled clients are excluded).
     *                 Successful:
     *                   type: integer
     *                   description: Notifications accepted by the push services.
     *                 Errors:
     *                   type: integer
     *                   description: Notifications rejected by the push services.
     *       '400':
     *         description: |
     *           Missing or invalid parameter, the channel does not exist, or the notification exceeds
     *           the Web Push size limit (3993 bytes of serialized notification, including title, content,
     *           URLs, and tag).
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
     */
    router.post('/:name/push', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const name = routeParameter(req, 'name');
        const body = bodyOf(req);
        const content = requiredString(body, 'MessageContent', 400, 'Missing MessageContent');
        const title = requiredString(body, 'MessageTitle', 400, 'Missing MessageTitle');
        const pushSecret = requiredString(body, 'PushSecret', 401, 'Missing PushSecret');
        const actionUrl = nonEmpty(optionalString(body, 'ActionUrl'));
        requireWebUrl(actionUrl, 'ActionUrl');
        const tag = nonEmpty(optionalString(body, 'MessageTag'));

        const [channel] = await database.query<ChannelRow[]>(
            'SELECT push_secret, icon_url, name FROM channel WHERE name = ?', [name]);
        if (channel === undefined) {
            throw new HttpError(400, 'Channel not existing');
        }
        if (!secretsEqual(pushSecret, channel.push_secret)) {
            throw new HttpError(401, 'Invalid PushSecret');
        }

        const payload: NotificationPayload = {
            title,
            body: content,
            timestamp: Date.now(),
            requireInteraction: isPersistent(body.MessageIsPersistent),
            badge: publicAssetUrl(config, 'badge.png'),
            icon: nonEmpty(channel.icon_url ?? undefined),
            tag,
            actions: actionUrl === undefined ? undefined : [
                { action: actionUrl, title: 'Details', icon: publicAssetUrl(config, 'details.png') },
                { action: 'dismiss', title: 'Schließen', icon: publicAssetUrl(config, 'dismiss.png') }
            ]
        };
        if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > maximumPayloadBytes) {
            throw new HttpError(400, 'Notification exceeds the Web Push size limit of ' + maximumPayloadBytes + ' bytes; shorten its texts or URLs');
        }

        await database.query<WriteResult>(
            'UPDATE channel SET last_push_timestamp = CURRENT_TIMESTAMP WHERE name = ?', [name]);
        const receivers = await database.query<ReceiverRow[]>(
            'SELECT cl.token, cl.delivery_details FROM client cl INNER JOIN subscription s ON cl.token = s.client_token WHERE s.channel_name = ? AND cl.delivery_disabled = 0',
            [name]);
        const result = await dispatch(sendPush, config.pushServiceHosts, receivers.map(receiver => receiver.delivery_details), payload,
            // The TTL header must be an integer number of seconds.
            { TTL: Math.ceil(ttlMinutes(body.MessageTtl) * 60) });

        // Clients only contact the server when the user interacts with the page, so accepted
        // deliveries are the only activity signal for passive subscribers (see the purge in base.ts).
        const reachedReceivers = receivers.filter((_receiver, index) => result.accepted[index]);
        const expiredReceivers = receivers.filter((_receiver, index) => result.expired[index]);
        await Promise.all(expiredReceivers.map(async receiver => {
            try {
                await disableExpiredClient(database, receiver.token, receiver.delivery_details);
            }
            catch {
                // Preserve the completed push response, but make failed cleanup visible.
                console.error('Unable to disable expired push client');
            }
        }));
        if (reachedReceivers.length > 0) {
            try {
                const endpointConditions = reachedReceivers
                    .map(() => '(token = ? AND delivery_details_hash = SHA2(?, 256))')
                    .join(' OR ');
                const endpointValues = reachedReceivers.flatMap(receiver => [receiver.token, receiver.delivery_details]);
                await database.query<WriteResult>(
                    'UPDATE client SET modification_timestamp = CURRENT_TIMESTAMP WHERE delivery_disabled = 0 AND (' + endpointConditions + ')',
                    endpointValues);
            }
            catch {
                // Notifications were already sent; report them rather than failing the request.
                console.error('Unable to record client activity');
            }
        }

        await recordActivity(database, activity, channel.name, title, result.successful, result.errors);
        res.status(200).json({
            Message: 'Push notifications sent.',
            Errors: result.errors,
            Successful: result.successful,
            Total: receivers.length
        });
    }));

    router.get('/:name/push', reject(405, 'GET not allowed.'));
    router.delete('/:name/push', reject(405, 'DELETE not allowed.'));

    /**
     * @openapi
     * /channels/{name}:
     *   delete:
     *     tags: [Channels]
     *     summary: Delete a channel and its subscriptions
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         description: Name of the target push channel.
     *         schema:
     *           type: string
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/ChannelAdministration'
     *     responses:
     *       '200':
     *         description: Channel deleted.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '410':
     *         description: The channel does not exist (anymore).
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.delete('/:name', asyncHandler(async (req, res) => {
        const name = routeParameter(req, 'name');
        authorizeChannelAdministration(bodyOf(req), config);

        const result = await database.query<WriteResult>('DELETE FROM channel WHERE name = ?', [name]);
        if (result.affectedRows === 0) {
            throw new HttpError(410, 'Unable to delete channel, because it is already deleted');
        }
        res.status(200).json({ Message: 'Channel successfully deleted.' });
    }));

    /**
     * @openapi
     * /channels/{name}:
     *   get:
     *     tags: [Channels]
     *     summary: Read the public metadata of a channel
     *     description: Lets receivers display the channel's configured icon. Secrets are never returned.
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         description: Name of the push channel.
     *         schema:
     *           type: string
     *     responses:
     *       '200':
     *         description: Channel metadata.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [Name, IconUrl]
     *               properties:
     *                 Name:
     *                   type: string
     *                 IconUrl:
     *                   type: [string, 'null']
     *                   description: Icon shown with the channel's notifications, if configured.
     *       '404':
     *         description: The channel does not exist.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.get('/:name', asyncHandler(async (req, res) => {
        const name = routeParameter(req, 'name');
        const [channel] = await database.query<{ name: string; icon_url: string | null }[]>(
            'SELECT name, icon_url FROM channel WHERE name = ?', [name]);
        if (channel === undefined) {
            throw new HttpError(404, 'Channel not existing');
        }
        res.status(200).json({ Name: channel.name, IconUrl: nonEmpty(channel.icon_url ?? undefined) ?? null });
    }));
    router.post('/:name', reject(405, 'POST not allowed.'));

    /**
     * @openapi
     * /channels/{name}:
     *   put:
     *     tags: [Channels]
     *     summary: Update icon and subscription secret of a channel
     *     description: Both values are replaced; omitted values are cleared.
     *     parameters:
     *       - name: name
     *         in: path
     *         required: true
     *         description: Name of the target push channel.
     *         schema:
     *           type: string
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             allOf:
     *               - $ref: '#/components/schemas/ChannelAdministration'
     *               - type: object
     *                 properties:
     *                   SubscriptionSecret:
     *                     type: string
     *                     maxLength: 40
     *                   IconUrl:
     *                     type: string
     *                     maxLength: 200
     *                     pattern: '^https?://'
     *     responses:
     *       '200':
     *         description: Channel updated.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '400':
     *         $ref: '#/components/responses/BadRequest'
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '404':
     *         description: No channel with this name exists.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.put('/:name', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const name = routeParameter(req, 'name');
        const body = bodyOf(req);
        authorizeChannelAdministration(body, config);
        const iconUrl = optionalString(body, 'IconUrl');
        requireMaximumLength(iconUrl, 200, 'Maximum supported length for IconUrl is 200 characters');
        requireWebUrl(iconUrl, 'IconUrl');
        const subscriptionSecret = optionalString(body, 'SubscriptionSecret');
        requireMaximumLength(subscriptionSecret, 40, 'Maximum supported length for SubscriptionSecret is 40 characters');

        // Omitted fields are cleared, as documented for this endpoint.
        const result = await database.query<WriteResult>(
            'UPDATE channel SET icon_url = ?, subscription_secret = ? WHERE name = ?',
            [iconUrl ?? null, subscriptionSecret ?? null, name]);
        if (result.affectedRows === 0) {
            throw new HttpError(404, 'No channel with this name present.');
        }
        res.status(200).json({ Message: 'Channel successfully updated.' });
    }));

    return router;
}
