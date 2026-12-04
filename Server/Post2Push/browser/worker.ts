/// <reference path="shared.ts" />

namespace Post2PushWorker {
    declare const self: ServiceWorkerGlobalScope;
    const worker = self;
    importScripts('shared.js');

    async function broadcast(type: string): Promise<void> {
        if (typeof BroadcastChannel === 'function') {
            try {
                const channel = new BroadcastChannel('Post2PushHistory');
                try {
                    channel.postMessage({ type });
                } finally {
                    channel.close();
                }
            } catch (error) {
                console.error('Unable to broadcast notification history:', error);
            }
        }
        for (const client of await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
            client.postMessage({ type });
        }
    }

    worker.addEventListener('install', event => event.waitUntil(worker.skipWaiting()));
    worker.addEventListener('activate', event => event.waitUntil(worker.clients.claim()));

    worker.addEventListener('push', event => {
        event.waitUntil((async () => {
            const payload: unknown = event.data?.json();
            const notification = Post2Push.message(payload);
            const receivedAt = Date.now();
            const entry: Post2Push.HistoryEntry = { ...notification, receivedAt, id: crypto.randomUUID() };
            const persist = Post2Push.history('add', entry, receivedAt)
                .then(() => broadcast('history-updated'), async (error: unknown) => {
                    console.error('Unable to save notification history:', error);
                    await broadcast('history-error');
                });
            await Promise.all([
                persist,
                worker.registration.showNotification(notification.title, {
                    ...notification,
                    data: { url: Post2Push.target(notification), id: entry.id }
                })
            ]);
        })());
    });

    worker.addEventListener('notificationclick', event => {
        event.notification.close();
        if (event.action === 'dismiss') return;
        const data: unknown = event.notification.data;
        const actions: unknown = 'actions' in event.notification ? event.notification.actions : undefined;
        const legacyTarget: unknown = Array.isArray(actions)
            ? actions.find((action: unknown) => Post2Push.isObject(action) && Post2Push.httpUrl(action.action))
            : undefined;
        const url = Post2Push.httpUrl(event.action) ??
            (Post2Push.isObject(data) ? Post2Push.httpUrl(data.url) : undefined) ??
            (Post2Push.isObject(legacyTarget) ? Post2Push.httpUrl(legacyTarget.action) : undefined) ??
            `${Post2Push.apiUrl}/public/subscribe.html`;
        event.waitUntil((async () => {
            for (const client of await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
                if (client.url === url) {
                    await client.focus();
                    return;
                }
            }
            await worker.clients.openWindow(url);
        })());
    });
}
