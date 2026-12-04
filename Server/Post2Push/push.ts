import { createECDH, timingSafeEqual } from 'crypto';
import webpush = require('web-push');
import AppConfig = require('./config/app.config');
import { isJsonObject } from './http/validation';

/** Web Push subscription as produced by the browser's `PushSubscription.toJSON()`. */
export interface DeliveryDetails {
    endpoint: string;
    expirationTime?: number | null;
    keys: {
        p256dh: string;
        auth: string;
    };
}

export interface NotificationAction {
    action: string;
    title: string;
    icon: string;
}

/**
 * Largest serialized payload (UTF-8 bytes) that fits the 4096-byte Web Push message limit
 * after aes128gcm encryption (86-byte header, 16-byte tag, 1-byte padding delimiter).
 */
export const maximumPayloadBytes = 3993;

/** Payload contract consumed by `public/worker.js`. */
export interface NotificationPayload {
    title: string;
    body: string;
    timestamp: number;
    requireInteraction?: boolean;
    badge: string;
    icon?: string;
    tag?: string;
    actions?: NotificationAction[];
}

export interface PushOptions {
    /** Seconds the push service should retain the message while the receiver is offline. */
    TTL: number;
}

export type PushSender = (receiver: DeliveryDetails, payload: string, options: PushOptions) => Promise<unknown>;

export function isDeliveryDetails(value: unknown): value is DeliveryDetails {
    if (!isJsonObject(value) || typeof value.endpoint !== 'string' || !isJsonObject(value.keys)) {
        return false;
    }
    if (typeof value.keys.p256dh !== 'string' || typeof value.keys.auth !== 'string') {
        return false;
    }
    if (value.expirationTime !== undefined && value.expirationTime !== null && typeof value.expirationTime !== 'number') {
        return false;
    }
    try {
        return new URL(value.endpoint).protocol === 'https:';
    }
    catch {
        return false;
    }
}

/** Decodes unpadded (or padded) base64url; `undefined` for other alphabets or malformed lengths. */
function decodeBase64Url(value: string): Buffer | undefined {
    const unpadded = value.replace(/={1,2}$/, '');
    // Buffer decoding silently skips invalid characters, so the alphabet is checked first.
    return /^[A-Za-z0-9_-]+$/.test(unpadded) && unpadded.length % 4 !== 1 ? Buffer.from(unpadded, 'base64url') : undefined;
}

const keyAgreement = createECDH('prime256v1');
keyAgreement.generateKeys();

/**
 * Checks the message encryption keys (RFC 8291): `p256dh` must be an uncompressed P-256 public key
 * (65 bytes) and `auth` a 16-byte secret. web-push only checks lengths, and only when pushing.
 */
export function hasValidDeliveryKeys(details: DeliveryDetails): boolean {
    const publicKey = decodeBase64Url(details.keys.p256dh);
    if (decodeBase64Url(details.keys.auth)?.length !== 16 || publicKey?.length !== 65) {
        return false;
    }
    try {
        keyAgreement.computeSecret(publicKey);
        return true;
    }
    catch {
        return false;
    }
}

/** Whether stored delivery details use the same encryption keys, proving the caller owns that registration. */
export function hasSameDeliveryKeys(stored: string, details: DeliveryDetails): boolean {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stored);
    }
    catch {
        return false;
    }
    if (!isDeliveryDetails(parsed)) {
        return false;
    }
    const decoded = (keys: DeliveryDetails['keys']) =>
        Buffer.concat([decodeBase64Url(keys.p256dh) ?? Buffer.alloc(0), decodeBase64Url(keys.auth) ?? Buffer.alloc(0)]);
    const expected = decoded(parsed.keys);
    const provided = decoded(details.keys);
    return expected.length === 81 && provided.length === 81 && timingSafeEqual(expected, provided);
}

const deliveryFields = new Set(['endpoint', 'expirationTime', 'keys']);
const keyFields = new Set(['p256dh', 'auth']);

/** Copies `source` without unknown fields, preserving the remaining fields' order. */
function pick(source: object, fields: ReadonlySet<string>, replace: (field: string, value: unknown) => unknown = (_field, value) => value): Record<string, unknown> {
    return Object.fromEntries(Object.entries(source)
        .filter(([field]) => fields.has(field))
        .map(([field, value]) => [field, replace(field, value)]));
}

/**
 * Removes fields not needed for delivery. The client's field order is kept (browsers differ),
 * so the serialized form, and thereby the stored hash, equals that of existing registrations.
 */
export function canonicalDeliveryDetails(details: DeliveryDetails): Record<string, unknown> {
    return pick(details, deliveryFields, (field, value) =>
        field === 'keys' && typeof value === 'object' && value !== null ? pick(value, keyFields) : value);
}

/** Checks an endpoint against the configured push-service hosts (see `config/push-services.ts`). */
export function isAllowedPushEndpoint(endpoint: string, allowedHosts: readonly string[]): boolean {
    let url: URL;
    try {
        url = new URL(endpoint);
    }
    catch {
        return false;
    }
    if (allowedHosts.includes('*')) {
        return true;
    }
    // web-push connects to the host as parsed by the legacy `url.parse`, which differs from the
    // WHATWG parser for unusual characters (`https://evil.com;.notify.windows.com/` targets evil.com).
    if (!/^[a-z0-9.-]+$/.test(url.hostname)) {
        return false;
    }
    const host = url.host;
    return allowedHosts.some(allowed =>
        allowed === host || (allowed.startsWith('*.') && host.endsWith(allowed.slice(1))));
}

/** web-push waits indefinitely by default; an unresponsive endpoint would block the push response. */
const pushServiceTimeoutMilliseconds = 30_000;

export function createWebPushSender(config: AppConfig): PushSender {
    const vapidDetails = {
        subject: config.vapidContactInfo,
        publicKey: config.publicVapidKey,
        privateKey: config.privateVapidKey
    };
    // Fail at startup rather than on the first push if the VAPID configuration is invalid.
    webpush.setVapidDetails(vapidDetails.subject, vapidDetails.publicKey, vapidDetails.privateKey);
    return (receiver, payload, options) => webpush.sendNotification(receiver, payload, { ...options, vapidDetails, timeout: pushServiceTimeoutMilliseconds });
}

export interface DispatchResult {
    successful: number;
    errors: number;
    /** Per receiver, in input order: whether the push service accepted the message. */
    accepted: boolean[];
    /** Per receiver, whether the push service says its subscription no longer exists. */
    expired: boolean[];
}

function isExpiredSubscriptionError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
        return false;
    }
    return error.statusCode === 404 || error.statusCode === 410;
}

/**
 * Sends one payload to every receiver and waits for all push-service responses.
 * Receivers are the raw `delivery_details` JSON strings stored in the database.
 */
export async function dispatch(send: PushSender, allowedHosts: readonly string[], storedReceivers: readonly string[], payload: NotificationPayload, options: PushOptions): Promise<DispatchResult> {
    const serializedPayload = JSON.stringify(payload);
    const results = await Promise.allSettled(storedReceivers.map(async stored => {
        const receiver: unknown = JSON.parse(stored);
        if (!isDeliveryDetails(receiver)) {
            throw new Error('Stored delivery details are invalid.');
        }
        // Also covers clients registered before the host was disallowed; they are kept, not removed.
        if (!isAllowedPushEndpoint(receiver.endpoint, allowedHosts)) {
            throw new Error('Push service host is not allowed: ' + new URL(receiver.endpoint).host);
        }
        await send(receiver, serializedPayload, options);
    }));

    let errors = 0;
    for (const result of results) {
        if (result.status === 'rejected') {
            errors++;
            console.error('Error while sending push notification:', result.reason);
        }
    }
    return {
        successful: results.length - errors,
        errors,
        accepted: results.map(result => result.status === 'fulfilled'),
        expired: results.map(result => result.status === 'rejected' && isExpiredSubscriptionError(result.reason))
    };
}

/** Delivers informational notifications without making them part of the HTTP response. */
export function sendInBackground(send: PushSender, allowedHosts: readonly string[], storedReceiver: string, payload: NotificationPayload, options: PushOptions): Promise<DispatchResult> {
    return dispatch(send, allowedHosts, [storedReceiver], payload, options);
}
