import webpush = require('web-push');
import AppConfig = require('./config/app.config');
import { isJsonObject } from './http/validation';

/** Web Push subscription as produced by the browser's `PushSubscription.toJSON()`. */
export interface DeliveryDetails {
    endpoint: string;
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
    try {
        return new URL(value.endpoint).protocol === 'https:';
    }
    catch {
        return false;
    }
}

export function createWebPushSender(config: AppConfig): PushSender {
    const vapidDetails = {
        subject: config.vapidContactInfo,
        publicKey: config.publicVapidKey,
        privateKey: config.privateVapidKey
    };
    // Fail at startup rather than on the first push if the VAPID configuration is invalid.
    webpush.setVapidDetails(vapidDetails.subject, vapidDetails.publicKey, vapidDetails.privateKey);
    return (receiver, payload, options) => webpush.sendNotification(receiver, payload, { ...options, vapidDetails });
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
export async function dispatch(send: PushSender, storedReceivers: readonly string[], payload: NotificationPayload, options: PushOptions): Promise<DispatchResult> {
    const serializedPayload = JSON.stringify(payload);
    const results = await Promise.allSettled(storedReceivers.map(async stored => {
        const receiver: unknown = JSON.parse(stored);
        if (!isDeliveryDetails(receiver)) {
            throw new Error('Stored delivery details are invalid.');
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
export function sendInBackground(send: PushSender, storedReceiver: string, payload: NotificationPayload, options: PushOptions): Promise<DispatchResult> {
    return dispatch(send, [storedReceiver], payload, options);
}
