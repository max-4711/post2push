/*
 * /clients/...
 */
import express = require('express');
import { DatabaseError, WriteResult } from '../database';
import { asyncHandler, HttpError, reject } from '../http/errors';
import { bodyOf, JsonObject, optionalString, requireJsonContent, routeParameter } from '../http/validation';
import { generateToken } from '../helpers/tokens';
import { isDeliveryDetails } from '../push';
import { requireMaximumLength, RouteDependencies } from './shared';

interface ClientInput {
    /** Stored verbatim; its SHA-256 hash enforces one client per delivery endpoint. */
    deliveryDetails: string;
    name: string | undefined;
}

function clientInput(body: JsonObject): ClientInput {
    const deliveryDetails = body.DeliveryDetails;
    if (deliveryDetails === undefined || deliveryDetails === null) {
        throw new HttpError(400, 'Missing DeliveryDetails');
    }
    if (!isDeliveryDetails(deliveryDetails)) {
        throw new HttpError(400, 'DeliveryDetails must contain an https endpoint and the keys p256dh and auth');
    }
    const name = optionalString(body, 'Name');
    requireMaximumLength(name, 50, 'Maximum supported length for Name is 50 characters');
    // Serialize the original object so stored hashes stay identical to those of existing clients.
    return { deliveryDetails: JSON.stringify(deliveryDetails), name };
}

export function createClientRouter({ database }: RouteDependencies): express.Router {
    const router = express.Router();

    router.delete('/', reject(405, 'DELETE not allowed.'));
    router.get('/', reject(405, 'Not supported.'));

    router.post('/', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const { deliveryDetails, name } = clientInput(bodyOf(req));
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

    router.delete('/:token', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const result = await database.query<WriteResult>('DELETE FROM client WHERE token = ?', [token]);
        if (result.affectedRows === 0) {
            throw new HttpError(410, 'Unable to delete client because it is already deleted');
        }
        res.status(200).json({ Message: 'Client successfully deleted.' });
    }));

    router.get('/:token', asyncHandler(async (req, res) => {
        const token = routeParameter(req, 'token');
        const subscriptions = await database.query<{ token: string }[]>(
            'SELECT token FROM subscription WHERE client_token = ?', [token]);
        res.status(200).json({ Subscriptions: subscriptions.map(subscription => subscription.token) });
    }));

    router.post('/:token', reject(405, 'POST not allowed.'));

    router.put('/:token', asyncHandler(async (req, res) => {
        requireJsonContent(req);
        const token = routeParameter(req, 'token');
        const { deliveryDetails, name } = clientInput(bodyOf(req));

        let result: WriteResult;
        try {
            result = name === undefined
                ? await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
                    [deliveryDetails, deliveryDetails, token])
                : await database.query<WriteResult>(
                    'UPDATE client SET delivery_details = ?, delivery_details_hash = SHA2(?, 256), name = ?, modification_timestamp = CURRENT_TIMESTAMP WHERE token = ?',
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
