import type AppConfig = require('../config/app.config');
import type { Database } from '../database';
import type { WriteResult } from '../database';
import type { PushSender } from '../push';
import { HttpError } from '../http/errors';
import { JsonObject, optionalString } from '../http/validation';
import { secretsEqual } from '../helpers/tokens';

export type RouteConfig = Pick<AppConfig, 'channelcreationsecret' | 'applicationUrl' | 'baseRoute'>;

export interface RouteDependencies {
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

/** Removes a client only if it still has the endpoint that the push service rejected. */
export async function removeExpiredClient(database: Database, token: string, deliveryDetails: string): Promise<void> {
    await database.query<WriteResult>(
        'DELETE FROM client WHERE token = ? AND delivery_details_hash = SHA2(?, 256)',
        [token, deliveryDetails]);
}
