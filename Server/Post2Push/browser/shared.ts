namespace Post2Push {
    export const historyLifetime = 24 * 60 * 60 * 1000;
    export const cookieName = 'SubscriptionsCookie';
    export const apiUrl = 'https://PIPELINE_INSERT_APP_URL';
    export const publicVapidKey = 'PIPELINE_INSERT_PUBLICVAPIDKEY';
    export const scope = '/post2push/public/';

    export function isObject(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    export function httpUrl(value: unknown): string | undefined {
        if (typeof value !== 'string' || !value) return undefined;
        try {
            const url = new URL(value);
            return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
        } catch {
            return undefined;
        }
    }

    export interface Action {
        action: string;
        title: string;
        icon?: string;
    }

    export interface Message {
        title: string;
        body: string;
        timestamp: number;
        requireInteraction: boolean;
        icon?: string;
        badge?: string;
        tag?: string;
        actions: Action[];
    }

    export interface HistoryEntry extends Message {
        id: string;
        receivedAt: number;
    }

    export function message(value: unknown): Message {
        if (!isObject(value) || typeof value.title !== 'string' || typeof value.body !== 'string') {
            throw new Error('Invalid notification payload.');
        }
        const actions: Action[] = [];
        if (Array.isArray(value.actions)) {
            for (const item of value.actions) {
                if (!isObject(item) || typeof item.title !== 'string') continue;
                const action = item.action === 'dismiss' ? 'dismiss' : httpUrl(item.action);
                if (action) actions.push({ action, title: item.title, icon: httpUrl(item.icon) });
            }
        }
        return {
            title: value.title, body: value.body,
            timestamp: typeof value.timestamp === 'number' && Number.isFinite(value.timestamp) ? value.timestamp : Date.now(),
            requireInteraction: value.requireInteraction === true,
            icon: httpUrl(value.icon), badge: httpUrl(value.badge),
            tag: typeof value.tag === 'string' && value.tag ? value.tag : undefined,
            actions
        };
    }

    export function target(message: Message): string | undefined {
        return message.actions.find(action => action.action !== 'dismiss')?.action;
    }

    export async function history(
        operation: 'list' | 'add' | 'delete' | 'clear', entry?: HistoryEntry | string, now = Date.now()
    ): Promise<HistoryEntry[]> {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('Post2PushReceiver', 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore('notifications', { keyPath: 'id' });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Notification storage is blocked by another tab.'));
        });
        database.onversionchange = () => database.close();
        try {
            return await new Promise<HistoryEntry[]>((resolve, reject) => {
                const transaction = database.transaction('notifications', 'readwrite');
                const store = transaction.objectStore('notifications');
                const entries: HistoryEntry[] = [];
                transaction.oncomplete = () => resolve(entries.sort((a, b) => b.receivedAt - a.receivedAt));
                transaction.onabort = () => reject(transaction.error ?? new Error('Notification storage transaction aborted.'));
                transaction.onerror = () => reject(transaction.error);
                if (operation === 'clear') store.clear();
                if (operation === 'delete' && typeof entry === 'string') store.delete(entry);
                if (operation === 'add' && typeof entry === 'object') store.put(entry);
                const request = store.openCursor();
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) return;
                    const value: unknown = cursor.value;
                    if (!isObject(value) || typeof value.id !== 'string' ||
                        typeof value.receivedAt !== 'number' || !Number.isFinite(value.receivedAt) ||
                        value.receivedAt <= now - historyLifetime) {
                        cursor.delete();
                    } else {
                        try {
                            entries.push({ ...message(value), id: value.id, receivedAt: value.receivedAt });
                        } catch (error) {
                            console.error('Removing invalid stored notification:', error);
                            cursor.delete();
                        }
                    }
                    cursor.continue();
                };
            });
        } finally {
            database.close();
        }
    }

    export interface Channel {
        name: string;
        secret: string;
    }

    export function channel(name: string, secret = ''): Channel {
        if (!/^[a-zA-Z0-9]{1,50}$/.test(name)) throw new Error('channelInvalid');
        return { name, secret };
    }

    export function subscriptionLink(search: string, hash: string): Channel | undefined {
        const fragment = new URLSearchParams(hash.replace(/^#/, ''));
        const params = fragment.has('channel') ? fragment : new URLSearchParams(search);
        const name = params.get('channel');
        return name === null ? undefined : channel(name, params.get('secret') ?? '');
    }

    export function language(preferences: readonly string[]): 'de' | 'en' {
        for (const preference of preferences) {
            const language = preference.toLowerCase().split('-')[0];
            if (language === 'de' || language === 'en') return language;
        }
        return 'en';
    }

    export function browserName(userAgent: string): string | undefined {
        const browsers: readonly [string, RegExp][] = [
            ['Edge', /(?:Edg|EdgA|EdgiOS)\/([\d.]+)/],
            ['Opera', /(?:OPR|OPiOS)\/([\d.]+)/],
            ['Samsung Internet', /SamsungBrowser\/([\d.]+)/],
            ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
            ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
            ['Safari', /Version\/([\d.]+).*Safari\//]
        ];
        for (const [name, pattern] of browsers) {
            const version = pattern.exec(userAgent)?.[1];
            if (version) return `${name} ${version}`.slice(0, 50);
        }
        return undefined;
    }

    export function parseTokens(raw: string | null): string[] {
        if (!raw || raw === 'undefined' || raw === 'null') return [];
        const value: unknown = JSON.parse(raw);
        if (!Array.isArray(value) || value.some(token => typeof token !== 'string' || !token)) {
            throw new Error('Invalid saved client tokens.');
        }
        return value;
    }

    export function cookieTokens(cookie: string): string[] {
        const value = cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`));
        return parseTokens(value ? decodeURIComponent(value.slice(cookieName.length + 1)) : null);
    }

    export class ApiError extends Error {
        constructor(public readonly status: number, message: string) { super(message); }
    }

    export class StorageError extends Error {}

    export class Broker {
        constructor(
            private readonly request: typeof fetch,
            private readonly readTokens: () => string[],
            private readonly writeTokens: (tokens: string[]) => void
        ) {}

        private saveTokens(tokens: string[]): void {
            try {
                this.writeTokens(tokens);
            } catch (error) {
                throw new StorageError(error instanceof Error ? error.message : String(error));
            }
        }

        async json(path: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
            const response = await this.request(`${apiUrl}${path}`, body === undefined ? { method, signal: AbortSignal.timeout(30_000) } : {
                method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                signal: AbortSignal.timeout(30_000)
            });
            const value: unknown = await response.json();
            if (!response.ok) {
                throw new ApiError(response.status, isObject(value) && typeof value.Error === 'string' ? value.Error : `HTTP ${response.status}`);
            }
            if (!isObject(value)) throw new Error('Invalid API response.');
            return value;
        }

        async updateClient(deliveryDetails: unknown, name?: string): Promise<string> {
            const tokens = this.readTokens();
            const previous = tokens[0];
            const body = { DeliveryDetails: deliveryDetails, Name: name };
            if (previous) {
                try {
                    await this.json(`/clients/${encodeURIComponent(previous)}`, 'PUT', body);
                    return previous;
                } catch (error) {
                    if (!(error instanceof ApiError) || ![404, 409].includes(error.status)) throw error;
                }
            }
            const result = await this.json('/clients/', 'POST', body);
            if (typeof result.ClientToken !== 'string' || !result.ClientToken) throw new Error('Invalid client token response.');
            this.saveTokens(result.ClientToken === previous ? tokens : [result.ClientToken]);
            return result.ClientToken;
        }

        async isSubscribed(channel: Channel): Promise<boolean> {
            const token = this.readTokens()[0];
            if (!token) return false;
            const result = await this.json(
                `/clients/${encodeURIComponent(token)}/subscriptions/${encodeURIComponent(channel.name)}`, 'GET', undefined);
            if (typeof result.Subscribed !== 'boolean') throw new Error('Invalid subscription status response.');
            return result.Subscribed;
        }

        async subscribe(channel: Channel, clientToken: string): Promise<void> {
            const result = await this.json('/subscriptions', 'POST', {
                ChannelName: channel.name, ClientToken: clientToken, ChannelSubscriptionSecret: channel.secret
            });
            if (typeof result.SubscriptionToken !== 'string' || !result.SubscriptionToken) {
                throw new Error('Invalid subscription token response.');
            }
            const tokens = this.readTokens();
            if (!tokens.includes(result.SubscriptionToken)) this.saveTokens([...tokens, result.SubscriptionToken]);
        }

        /** Cancels this device's subscription on the server; an already missing subscription counts as cancelled. */
        async unsubscribe(channelName: string): Promise<void> {
            const clientToken = this.readTokens()[0];
            if (!clientToken) return;
            let result: Record<string, unknown>;
            try {
                result = await this.json('/subscriptions', 'DELETE', { ChannelName: channelName, ClientToken: clientToken });
            } catch (error) {
                if (error instanceof ApiError && error.status === 410) return;
                throw error;
            }
            const tokens = this.readTokens();
            if (typeof result.SubscriptionToken === 'string' && tokens.indexOf(result.SubscriptionToken) > 0) {
                this.saveTokens(tokens.filter(token => token !== result.SubscriptionToken));
            }
        }

        async channelIcon(channelName: string): Promise<string | undefined> {
            const result = await this.json(`/channels/${encodeURIComponent(channelName)}`, 'GET');
            return httpUrl(result.IconUrl);
        }
    }

    export function vapidKey(value: string): Uint8Array<ArrayBuffer> {
        const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
        return Uint8Array.from(raw, character => character.charCodeAt(0));
    }
}
