/*
 * /clients/...
 */
import express = require('express');
import { DatabaseError, WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, JsonObject, optionalString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken } from '../helpers/tokens';
import { canonicalDeliveryDetails, DeliveryDetails, hasSameDeliveryKeys, hasValidDeliveryKeys, isAllowedPushEndpoint, isDeliveryDetails } from '../push';
import { requireMaximumLength, RouteDependencies } from './shared';

/** Capacity of the `client.delivery_details` TEXT column. */
const maximumDeliveryDetailsBytes = 65535;

interface ClientInput {
    /** Serialized canonical delivery details. */
    deliveryDetails: string;
    /** Identifies the client: the SHA-256 hash of the endpoint is unique. */
    endpoint: string;
    details: DeliveryDetails;
    name: string | undefined;
}

function clientInput(body: JsonObject, allowedHosts: readonly string[]): ClientInput {
    const deliveryDetails = body.DeliveryDetails;
    if (deliveryDetails === undefined || deliveryDetails === null) {
        throw new HttpError(400, 'Missing DeliveryDetails');
    }
    if (!isDeliveryDetails(deliveryDetails)) {
        throw new HttpError(400, 'DeliveryDetails must contain an https endpoint and the keys p256dh and auth');
    }
    if (!hasValidDeliveryKeys(deliveryDetails)) {
        throw new HttpError(400, 'DeliveryDetails keys must be base64url-encoded: p256dh a P-256 public key, auth 16 bytes');
    }
    if (!isAllowedPushEndpoint(deliveryDetails.endpoint, allowedHosts)) {
        throw new HttpError(400, 'DeliveryDetails endpoint does not belong to a supported push service');
    }
    const name = optionalString(body, 'Name');
    requireMaximumLength(name, 50, 'Maximum supported length for Name is 50 characters');
    const serialized = JSON.stringify(canonicalDeliveryDetails(deliveryDetails));
    if (Buffer.byteLength(serialized, 'utf8') > maximumDeliveryDetailsBytes) {
        throw new HttpError(400, 'DeliveryDetails are too large');
    }
    return { deliveryDetails: serialized, endpoint: deliveryDetails.endpoint, details: deliveryDetails, name };
}

export function createClientRouter({ config, database }: RouteDependencies): express.Router {
    const router = express.Router();

    router.delete('/', reject(405, 'DELETE not allowed.'));
    router.get('/', reject(405, 'Not supported.'));

    /**
     * @openapi
     * /clients:
     *   post:
     *     tags: [Clients]
     *     summary: Register a client (push notification receiver)
     *     description: Only one client can exist per serialized delivery details. Registering existing delivery details returns the token of the existing client without re-enabling disabled delivery; use `PUT /clients/{token}` to update and re-enable it.
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/ClientInput'
     *     responses:
     *       '200':
     *         description: |
     *           A client with this endpoint and the same keys already exists. Its token is returned and its
     *           delivery details (e.g. `expirationTime`) and activity time are updated; disabled delivery stays disabled.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/ClientToken'
     *       '201':
     *         description: Client registered.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/ClientToken'
     *       '400':
     *         $ref: '#/components/responses/BadRequest'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '409':
     *         description: A client with this endpoint but different keys exists; create a new push subscription.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '429':
     *         $ref: '#/components/responses/TooManyRequests'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     * components:
     *   schemas:
     *     ClientToken:
     *       type: object
     *       required: [Message, ClientToken]
     *       properties:
     *         Message:
     *           type: string
     *         ClientToken:
     *           type: string
     *           description: Token referencing this client.
     */
    router.post('/', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const { deliveryDetails, endpoint, details, name } = clientInput(bodyOf(req), config.pushServiceHosts);
        const clientToken = generateToken(45);

        try {
            await database.query<WriteResult>(
                'INSERT INTO client (token, name, delivery_details, delivery_details_hash, endpoint_hash) VALUES (?, ?, ?, SHA2(?, 256), SHA2(?, 256))',
                [clientToken, name ?? null, deliveryDetails, deliveryDetails, endpoint]);
        }
        catch (error) {
            if (!(error instanceof DatabaseError && error.isDuplicateKey)) {
                throw error;
            }
            const [existing] = await database.query<{ token: string; delivery_details: string }[]>(
                'SELECT token, delivery_details FROM client WHERE endpoint_hash = SHA2(?, 256)', [endpoint]);
            if (existing === undefined) {
                throw error;
            }
            // The endpoint alone is known to the push service; only the keys prove ownership of the registration.
            if (!hasSameDeliveryKeys(existing.delivery_details, details)) {
                throw new HttpError(409, 'A client with this endpoint but different keys exists; create a new push subscription.');
            }
            await database.query<WriteResult>(
                'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), modification_timestamp = CURRENT_TIMESTAMP WHERE token = ? AND endpoint_hash = SHA2(?, 256)',
                [deliveryDetails, deliveryDetails, existing.token, endpoint]);
            res.status(200).json({ Message: 'Client already existing.', ClientToken: existing.token });
            return;
        }

        res.status(201).json({ Message: 'Client created.', ClientToken: clientToken });
    }));

    /**
     * @openapi
     * /clients/{token}:
     *   delete:
     *     tags: [Clients]
     *     summary: Delete a client and all of its subscriptions
     *     parameters:
     *       - name: token
     *         in: path
     *         required: true
     *         description: Token uniquely identifying the client.
     *         schema:
     *           type: string
     *     responses:
     *       '200':
     *         description: Client deleted.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '410':
     *         description: The client does not exist (anymore).
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.delete('/:token', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const result = await database.query<WriteResult>('DELETE FROM client WHERE token = ?', [token]);
        if (result.affectedRows === 0) {
            throw new HttpError(410, 'Unable to delete client because it is already deleted');
        }
        res.status(200).json({ Message: 'Client successfully deleted.' });
    }));

    /**
     * @openapi
     * /clients/{token}:
     *   get:
     *     tags: [Clients]
     *     summary: List the subscriptions of a client
     *     parameters:
     *       - name: token
     *         in: path
     *         required: true
     *         description: Token uniquely identifying the client.
     *         schema:
     *           type: string
     *     responses:
     *       '200':
     *         description: Subscription tokens of the client (empty for unknown clients).
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [Subscriptions]
     *               properties:
     *                 Subscriptions:
     *                   type: array
     *                   items:
     *                     type: string
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.get('/:token', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const subscriptions = await database.query<{ token: string }[]>(
            'SELECT token FROM subscription WHERE client_token = ?', [token]);
        res.status(200).json({ Subscriptions: subscriptions.map(subscription => subscription.token) });
    }));

    router.post('/:token', reject(405, 'POST not allowed.'));

    /**
     * @openapi
     * /clients/{token}/subscriptions/{channel}:
     *   get:
     *     tags: [Clients]
     *     summary: Check whether a client is subscribed to a channel
     *     description: Requires the client token. Does not register a client, request permission, send a push, or refresh activity. Unknown clients or channels return false. Membership does not imply working delivery.
     *     parameters:
     *       - name: token
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *       - name: channel
     *         in: path
     *         required: true
     *         schema:
     *           type: string
     *     responses:
     *       '200':
     *         description: Whether the membership exists.
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               required: [Subscribed]
     *               properties:
     *                 Subscribed:
     *                   type: boolean
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.get('/:token/subscriptions/:channel', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const channel = routeParameter(req, 'channel');
        const [subscription] = await database.query<{ token: string }[]>(
            'SELECT token FROM subscription WHERE channel_name = ? AND client_token = ?', [channel, token]);
        res.status(200).json({ Subscribed: subscription !== undefined });
    }));

    /**
     * @openapi
     * /clients/{token}:
     *   put:
     *     tags: [Clients]
     *     summary: Update the delivery details and name of a client
     *     description: Also re-enables delivery after an expired endpoint and records client activity, which protects its subscriptions from the purge. The token and existing subscriptions are preserved.
     *     parameters:
     *       - name: token
     *         in: path
     *         required: true
     *         description: Token uniquely identifying the client.
     *         schema:
     *           type: string
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             $ref: '#/components/schemas/ClientInput'
     *     responses:
     *       '200':
     *         description: Client updated.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Message'
     *       '400':
     *         $ref: '#/components/responses/BadRequest'
     *       '404':
     *         description: No client with this token exists.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '406':
     *         $ref: '#/components/responses/NotAcceptable'
     *       '409':
     *         description: The endpoint belongs to another client; register a new client instead.
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Error'
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.put('/:token', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const token = routeParameter(req, 'token');
        const { deliveryDetails, endpoint, name } = clientInput(bodyOf(req), config.pushServiceHosts);

        let result: WriteResult;
        try {
            result = name === undefined
                ? await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), endpoint_hash = SHA2(?, 256), delivery_disabled = 0, modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
                    [deliveryDetails, deliveryDetails, endpoint, token])
                : await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), endpoint_hash = SHA2(?, 256), delivery_disabled = 0, name = ?, modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
                    [deliveryDetails, deliveryDetails, endpoint, name, token]);
        }
        catch (error) {
            if (error instanceof DatabaseError && error.isDuplicateKey) {
                throw new HttpError(409, 'Delivery details conflict with other client; register new one.');
            }
            throw error;
        }
        if (result.affectedRows === 0) {
            throw new HttpError(404, 'No client with this token present.');
        }
        res.status(200).json({ Message: 'Client successfully updated.' });
    }));

    return router;
}
