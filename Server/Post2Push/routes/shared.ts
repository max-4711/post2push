import type AppConfig = require('../config/app.config');
import type { Database } from '../database';
import type { WriteResult } from '../database';
import type { PushSender } from '../push';
import type { ActivityOptions } from '../telemetry';
import { HttpError } from '../http/errors';
import { JsonObject, optionalString } from '../http/validation';
import { secretsEqual } from '../helpers/tokens';

/**
 * @openapi
 * components:
 *   securitySchemes:
 *     adminSession:
 *       type: apiKey
 *       in: cookie
 *       name: __Secure-p2p-admin-session
 *       description: Administrator session established by OIDC login. Mutations also require the configured same-origin Origin header.
 *   parameters:
 *     AdminChannel:
 *       name: name
 *       in: path
 *       required: true
 *       schema: { type: string }
 *     AdminWindow:
 *       name: window
 *       in: query
 *       schema: { type: string, enum: [1h, 24h, 7d], default: 24h }
 *   schemas:
 *     Error:
 *       type: object
 *       required: [Error]
 *       properties:
 *         Error:
 *           type: string
 *           description: One sentence explaining what has gone wrong.
 *     Message:
 *       type: object
 *       required: [Message]
 *       properties:
 *         Message:
 *           type: string
 *           description: Human-readable confirmation.
 *     ChannelAdministration:
 *       type: object
 *       required: [ChannelCreationSecret]
 *       properties:
 *         ChannelCreationSecret:
 *           type: string
 *           description: Server secret (runtime variable `CHANNEL_CREATION_SECRET`) proving authorization to administer channels.
 *     DeliveryDetails:
 *       type: object
 *       description: |
 *         Web Push subscription as produced by the browser's `PushSubscription.toJSON()`. Only `endpoint`,
 *         `expirationTime`, and `keys` are stored; other fields are ignored. The serialized object may not
 *         exceed 65535 bytes.
 *       required: [endpoint, keys]
 *       properties:
 *         endpoint:
 *           type: string
 *           format: uri
 *           pattern: '^https://'
 *           description: Must belong to an allowed push service (runtime variable `PUSH_SERVICE_HOSTS`; by default the push services of current browsers).
 *         expirationTime:
 *           type: [number, 'null']
 *         keys:
 *           type: object
 *           required: [p256dh, auth]
 *           properties:
 *             p256dh:
 *               type: string
 *               pattern: '^[A-Za-z0-9_-]+={0,2}$'
 *               description: Base64url-encoded uncompressed P-256 public key (65 bytes).
 *             auth:
 *               type: string
 *               pattern: '^[A-Za-z0-9_-]+={0,2}$'
 *               description: Base64url-encoded authentication secret (16 bytes).
 *     ClientInput:
 *       type: object
 *       required: [DeliveryDetails]
 *       properties:
 *         DeliveryDetails:
 *           $ref: '#/components/schemas/DeliveryDetails'
 *         Name:
 *           type: string
 *           maxLength: 50
 *           description: Display name for this client. Not evaluated by the server.
 *   responses:
 *     BadRequest:
 *       description: Missing, wrongly typed, or invalid parameter, or malformed JSON.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Error'
 *     Unauthorized:
 *       description: Missing or invalid secret.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Error'
 *     NotAcceptable:
 *       description: The request body is not `application/json` (parameters such as `charset` are allowed).
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Error'
 *     TooManyRequests:
 *       description: Too many failed authentications or client registrations from this address; retry after the number of seconds in the `Retry-After` header.
 *       headers:
 *         Retry-After:
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Error'
 *     ServerError:
 *       description: Database or other internal error.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Error'
 */
export type RouteConfig = Pick<AppConfig, 'channelcreationsecret' | 'applicationUrl' | 'baseRoute' | 'pushServiceHosts'>;

export interface RouteDependencies {
    activity?: ActivityOptions;
    config: RouteConfig;
    database: Database;
    sendPush: PushSender;
}

export function publicAssetUrl(config: RouteConfig, fileName: string): string {
    return 'https://' + config.applicationUrl + '/public/' + fileName;
}

/** Ensures the request proves knowledge of the server-wide channel creation secret. */
export function authorizeChannelAdministration(body: JsonObject, config: RouteConfig): void {
    const secret = optionalString(body, 'ChannelCreationSecret');
    if (secret === undefined) {
        throw new HttpError(401, 'Missing ChannelCreationSecret');
    }
    if (!secretsEqual(secret, config.channelcreationsecret)) {
        throw new HttpError(401, 'Invalid ChannelCreationSecret');
    }
}

export function requireMaximumLength(value: string | undefined, maximum: number, message: string): void {
    if (value !== undefined && value.length > maximum) {
        throw new HttpError(400, message);
    }
}

/** Rejects values that are not absolute http(s) URLs; empty strings mean "not provided". */
export function requireWebUrl(value: string | undefined, field: string): void {
    if (value === undefined || value === '') {
        return;
    }
    let protocol: string | undefined;
    try {
        protocol = new URL(value).protocol;
    }
    catch {
        protocol = undefined;
    }
    if (protocol !== 'https:' && protocol !== 'http:') {
        throw new HttpError(400, field + ' must be an http or https URL');
    }
}

/** Disables only the rejected endpoint, without recording the failure as client activity. */
export async function disableExpiredClient(database: Database, token: string, deliveryDetails: string): Promise<void> {
    await database.query<WriteResult>(
        'UPDATE client SET delivery_disabled = 1, modification_timestamp = modification_timestamp WHERE token = ? AND delivery_details_hash = SHA2(?, 256)',
        [token, deliveryDetails]);
}
