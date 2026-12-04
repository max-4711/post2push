import { isIPv4, isIPv6 } from 'node:net';
import type { Request, RequestHandler, Response } from 'express';

export interface RateLimit {
    /** Counted events allowed per client address within one window. */
    maximum: number;
    windowMilliseconds: number;
}

export interface RateLimits {
    /** Requests rejected with 401 (missing or wrong secret). */
    failedAuthentication: RateLimit;
    /** Newly registered clients (`POST /clients` answered with 201). */
    clientRegistration: RateLimit;
}

export const defaultRateLimits: RateLimits = {
    failedAuthentication: { maximum: 10, windowMilliseconds: 15 * 60 * 1000 },
    clientRegistration: { maximum: 20, windowMilliseconds: 60 * 60 * 1000 }
};

/** Bounds memory use if many addresses are seen within one window. */
const maximumTrackedAddresses = 10_000;

interface Window {
    count: number;
    resetAt: number;
}

class FixedWindowCounter {
    private readonly windows = new Map<string, Window>();

    constructor(private readonly limit: RateLimit, private readonly now: () => number) { }

    /** Seconds until the key may retry, or undefined if it is not limited. */
    retryAfterSeconds(key: string): number | undefined {
        const window = this.current(key);
        if (window === undefined || window.count < this.limit.maximum) {
            return undefined;
        }
        return Math.max(1, Math.ceil((window.resetAt - this.now()) / 1000));
    }

    decrement(key: string): void {
        const window = this.current(key);
        if (window !== undefined && window.count > 0) {
            window.count--;
        }
    }

    increment(key: string): void {
        const window = this.current(key);
        if (window !== undefined) {
            window.count++;
            return;
        }
        this.prune();
        this.windows.set(key, { count: 1, resetAt: this.now() + this.limit.windowMilliseconds });
    }

    private current(key: string): Window | undefined {
        const window = this.windows.get(key);
        if (window !== undefined && window.resetAt <= this.now()) {
            this.windows.delete(key);
            return undefined;
        }
        return window;
    }

    private prune(): void {
        if (this.windows.size < maximumTrackedAddresses) {
            return;
        }
        const now = this.now();
        for (const [key, window] of this.windows) {
            if (window.resetAt <= now) {
                this.windows.delete(key);
            }
        }
        // Still full: forget the oldest entries (Map preserves insertion order).
        for (const key of this.windows.keys()) {
            if (this.windows.size < maximumTrackedAddresses) {
                break;
            }
            this.windows.delete(key);
        }
    }
}

/** First four groups of an IPv6 address: a single subscriber usually controls a whole /64. */
function ipv6Prefix(address: string): string {
    const [head = '', tail] = address.split('%', 1)[0]?.split('::') ?? [];
    const headGroups = head === '' ? [] : head.split(':');
    const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':');
    const groups = tail === undefined
        ? headGroups
        : [...headGroups, ...Array<string>(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups];
    return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64';
}

/**
 * Identifies the requesting client for rate limiting. Loopback and unknown addresses are not
 * limited: they typically mean the app runs behind a reverse proxy without `TRUST_PROXY`,
 * where limiting would treat all users as one client.
 */
export function clientKey(req: Request): string | undefined {
    let address = req.ip;
    if (address === undefined) {
        return undefined;
    }
    if (address.toLowerCase().startsWith('::ffff:') && isIPv4(address.slice(7))) {
        address = address.slice(7);
    }
    if (isIPv4(address)) {
        return address.startsWith('127.') ? undefined : address;
    }
    if (isIPv6(address)) {
        return address === '::1' ? undefined : ipv6Prefix(address.toLowerCase());
    }
    return undefined;
}

function tooManyRequests(res: Response, retryAfterSeconds: number): void {
    res.set('Retry-After', String(retryAfterSeconds));
    res.status(429).json({ Error: 'Too many requests; try again later.' });
}

/**
 * Blocks a client address after `limit.maximum` responses with `countedStatus` within one
 * window. Each request is counted on arrival, so parallel requests cannot exceed the limit,
 * and refunded when its response is sent with another status.
 */
function limitResponses(limit: RateLimit, countedStatus: number, now: () => number): RequestHandler {
    const counter = new FixedWindowCounter(limit, now);
    let warnedAboutUnknownClient = false;
    return (req, res, next) => {
        const key = clientKey(req);
        if (key === undefined) {
            if (!warnedAboutUnknownClient) {
                warnedAboutUnknownClient = true;
                console.warn('Rate limiting skipped: client address ' + String(req.ip) + ' is loopback or unknown. Behind a reverse proxy, set TRUST_PROXY.');
            }
            next();
            return;
        }
        const retryAfter = counter.retryAfterSeconds(key);
        if (retryAfter !== undefined) {
            tooManyRequests(res, retryAfter);
            return;
        }
        counter.increment(key);
        res.on('finish', () => {
            if (res.statusCode !== countedStatus) {
                counter.decrement(key);
            }
        });
        next();
    };
}

export interface RateLimiting {
    failedAuthentication: RequestHandler;
    clientRegistration: RequestHandler;
}

export function createRateLimiting(limits: RateLimits, now: () => number = Date.now): RateLimiting {
    return {
        failedAuthentication: limitResponses(limits.failedAuthentication, 401, now),
        clientRegistration: limitResponses(limits.clientRegistration, 201, now)
    };
}
