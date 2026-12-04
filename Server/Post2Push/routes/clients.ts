/*
 * /clients/...
 */
import express = require('express');
import { DatabaseError, WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, JsonObject, optionalString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken } from '../helpers/tokens';
import { canonicalDeliveryDetails, hasValidDeliveryKeys, isAllowedPushEndpoint, isDeliveryDetails } from '../push';
import { requireMaximumLength, RouteDependencies } from './shared';

/** Capacity of the `client.delivery_details` TEXT column. */
const maximumDeliveryDetailsBytes = 65535;

interface ClientInput {
    /** Serialized canonical delivery details; their SHA-256 hash enforces one client per delivery details. */
    deliveryDetails: string;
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
    return { deliveryDetails: serialized, name };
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
     *         description: A client with these delivery details already exists.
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
        const { deliveryDetails, name } = clientInput(bodyOf(req), config.pushServiceHosts);
        const clientToken = generateToken(45);

        try {
            await database.query<WriteResult>(
                'INSERT INTO client (token, name, delivery_details, delivery_details_hash) VALUES (?, ?, ?, SHA2(?, 256))',
                [clientToken, name ?? null, deliveryDetails, deliveryDetails]);
        }
        catch (error) {
            if (!(error instanceof DatabaseError && error.isDuplicateKey)) {
                throw error;
            }
            const [existing] = await database.query<{ token: string }[]>(
                'SELECT token FROM client WHERE delivery_details_hash = SHA2(?, 256)', [deliveryDetails]);
            if (existing === undefined) {
                throw error;
            }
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
     *         description: The delivery details belong to another client; register a new client instead.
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
        const { deliveryDetails, name } = clientInput(bodyOf(req), config.pushServiceHosts);

        let result: WriteResult;
        try {
            result = name === undefined
                ? await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), delivery_disabled = 0, modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
                    [deliveryDetails, deliveryDetails, token])
                : await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), delivery_disabled = 0, name = ?, modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
                    [deliveryDetails, deliveryDetails, name, token]);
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
