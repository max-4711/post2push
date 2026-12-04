/// <reference path="shared.ts" />

namespace Post2PushClient {
    const translations = {
        en: {
            tagline: 'Your notifications. One quiet place.', inbox: 'Inbox', lastDay: 'Received in the last 24 hours',
            clear: 'Clear all', clearConfirm: 'Delete all notification history on this device?', empty: 'All caught up.',
            emptyHint: 'New notifications will appear here, even when this app is closed.',
            subscribe: 'Subscribe', channel: 'Channel name', secret: 'Subscription secret (if required)',
            icon: 'Logo URL (optional)', channels: 'Remembered channels', reconnect: 'Re-subscribe to all',
            noChannels: 'No channels remembered yet. Existing subscriptions are kept; enter their details once to enable re-subscription.',
            privacy: 'After a successful subscription, the channel name and secret are saved on this device so you can re-subscribe.',
            ready: 'Ready when you are.', working: 'Working…', subscribed: 'Subscribed. Look for the confirmation notification.',
            reconnected: 'Re-subscription requested. Look for confirmation notifications.',
            permission: 'Allow notifications in your browser/site settings, then try again.',
            unsupported: 'Push is unavailable. Use HTTPS and a supported browser. On iPhone/iPad, add this app to the Home Screen and open it from there.',
            help: 'On iPhone/iPad, add this app to the Home Screen first. Notifications require your permission.',
            historyError: 'Notification history could not be saved or loaded. Check this browser’s site storage settings.',
            error: 'Could not complete the operation: ', channelInvalid: 'Use a channel name of 1–50 letters or digits.',
            remove: 'Remove notification', open: 'Open link', forget: 'Unsubscribe', forgetConfirm: 'Unsubscribe from this channel and remove its saved secret from this device?',
            unsubscribed: 'Unsubscribed and removed from this device.',
            invitation: 'You are invited to subscribe to', manual: 'Enter a different channel', link: 'Create subscription link',
            linkWarning: 'This link contains the subscription secret. Share it only with intended subscribers.',
            tools: 'API tools', create: 'Create channel', creationSecret: 'Channel creation secret', pushSecret: 'Push secret',
            post: 'Send notification', title: 'Title', body: 'Message', actionUrl: 'Link URL (optional)', persistent: 'Keep notification visible',
            sent: 'Notification sent.', created: 'Channel created. Save its push secret:', reference: 'API reference',
            oldHistory: 'History expires after 24 hours. It stays on this device and can be removed at any time.',
            storageWarning: 'The server accepted the request, but its details could not be saved on this device: ',
            saved: 'Saved on this device', refresh: 'Refresh',
            reconnectOne: 'Re-subscribe', failedChannels: 'Some channels could not be re-subscribed:',
            dismiss: 'Close', alreadySubscribed: 'Already subscribed to this channel. Re-subscribe to refresh delivery details and send a confirmation.',
            showInbox: 'Open inbox'
        },
        de: {
            tagline: 'Deine Nachrichten. Ein ruhiger Ort.', inbox: 'Posteingang', lastDay: 'Empfangen in den letzten 24 Stunden',
            clear: 'Alle löschen', clearConfirm: 'Den gesamten Nachrichtenverlauf auf diesem Gerät löschen?', empty: 'Alles auf dem neuesten Stand.',
            emptyHint: 'Neue Nachrichten erscheinen hier, auch wenn diese App geschlossen ist.',
            subscribe: 'Abonnieren', channel: 'Kanalname', secret: 'Abonnement-Geheimnis (falls erforderlich)',
            icon: 'Logo-URL (optional)', channels: 'Gespeicherte Kanäle', reconnect: 'Alle erneut abonnieren',
            noChannels: 'Noch keine Kanäle gespeichert. Bestehende Abonnements bleiben erhalten; gib ihre Daten einmal ein, um sie erneut abonnieren zu können.',
            privacy: 'Nach einem erfolgreichen Abonnement werden Kanalname und Geheimnis auf diesem Gerät gespeichert, damit du erneut abonnieren kannst.',
            ready: 'Bereit, wenn du es bist.', working: 'Einen Moment…', subscribed: 'Abonniert. Achte auf die Bestätigungsnachricht.',
            reconnected: 'Erneutes Abonnement angefordert. Achte auf die Bestätigungsnachrichten.',
            permission: 'Erlaube Benachrichtigungen in den Browser-/Website-Einstellungen und versuche es erneut.',
            unsupported: 'Push ist nicht verfügbar. Verwende HTTPS und einen unterstützten Browser. Füge die App auf iPhone/iPad zum Home-Bildschirm hinzu und öffne sie dort.',
            help: 'Füge diese App auf iPhone/iPad zuerst zum Home-Bildschirm hinzu. Benachrichtigungen benötigen deine Erlaubnis.',
            historyError: 'Der Nachrichtenverlauf konnte nicht gespeichert oder geladen werden. Prüfe die Website-Speichereinstellungen des Browsers.',
            error: 'Der Vorgang konnte nicht abgeschlossen werden: ', channelInvalid: 'Verwende einen Kanalnamen mit 1–50 Buchstaben oder Ziffern.',
            remove: 'Nachricht entfernen', open: 'Link öffnen', forget: 'Abbestellen', forgetConfirm: 'Diesen Kanal abbestellen und sein gespeichertes Geheimnis von diesem Gerät entfernen?',
            unsubscribed: 'Abbestellt und von diesem Gerät entfernt.',
            invitation: 'Du bist eingeladen, diesen Kanal zu abonnieren:', manual: 'Anderen Kanal eingeben', link: 'Abonnement-Link erstellen',
            linkWarning: 'Dieser Link enthält das Abonnement-Geheimnis. Teile ihn nur mit den vorgesehenen Empfängern.',
            tools: 'API-Werkzeuge', create: 'Kanal erstellen', creationSecret: 'Geheimnis zur Kanalerstellung', pushSecret: 'Push-Geheimnis',
            post: 'Nachricht senden', title: 'Titel', body: 'Nachricht', actionUrl: 'Link-URL (optional)', persistent: 'Benachrichtigung sichtbar halten',
            sent: 'Nachricht gesendet.', created: 'Kanal erstellt. Speichere sein Push-Geheimnis:', reference: 'API-Referenz',
            oldHistory: 'Nachrichten verfallen nach 24 Stunden. Sie bleiben auf diesem Gerät und können jederzeit entfernt werden.',
            storageWarning: 'Der Server hat die Anfrage bestätigt, aber ihre Daten konnten auf diesem Gerät nicht gespeichert werden: ',
            saved: 'Auf diesem Gerät gespeichert', refresh: 'Aktualisieren',
            reconnectOne: 'Erneut abonnieren', failedChannels: 'Einige Kanäle konnten nicht erneut abonniert werden:',
            dismiss: 'Schließen', alreadySubscribed: 'Dieser Kanal ist bereits abonniert. Erneutes Abonnieren aktualisiert die Zustelldaten und sendet eine Bestätigung.',
            showInbox: 'Posteingang öffnen'
        }
    };
    type TextKey = keyof typeof translations.en;
    const locale = Post2Push.language(navigator.languages ?? [navigator.language]);
    const text = translations[locale];
    const tokensKey = 'Post2PushTokens';
    const channelsKey = 'Post2PushChannels';
    let busy = false;
    let registrationPromise: Promise<ServiceWorkerRegistration> | undefined;
    let renderedHistory: string | undefined;
    let invitationChanged = false;

    function element<T extends HTMLElement>(id: string, type: { new(): T }): T {
        const result = document.getElementById(id);
        if (!(result instanceof type)) throw new Error(`Missing UI element: ${id}`);
        return result;
    }

    function value(id: string): string { return element(id, HTMLInputElement).value; }
    function feedback(message: string, error = false): void {
        const status = element('feedback', HTMLElement);
        status.textContent = message;
        status.dataset.kind = error ? 'error' : 'success';
    }
    function errorText(error: unknown): string {
        if (error instanceof Post2Push.StorageError) return text.storageWarning + error.message;
        if (error instanceof Error) {
            return error.message === 'channelInvalid' ? text.channelInvalid : error.message;
        }
        return String(error);
    }

    function readTokens(): string[] {
        const stored = localStorage.getItem(tokensKey);
        return stored === null ? Post2Push.cookieTokens(document.cookie) : Post2Push.parseTokens(stored);
    }

    function writeTokens(tokens: string[]): void {
        const json = JSON.stringify(tokens);
        localStorage.setItem(tokensKey, json);
        const cookie = `${Post2Push.cookieName}=${encodeURIComponent(json)}; max-age=157680000; path=/; SameSite=Lax; Secure`;
        if (cookie.length < 3800) document.cookie = cookie;
        else console.warn('Token list exceeds cookie capacity; retained in local storage.');
    }

    function readChannels(): Post2Push.Channel[] {
        const raw = localStorage.getItem(channelsKey);
        if (raw === null) return [];
        const data: unknown = JSON.parse(raw);
        if (!Array.isArray(data)) throw new Error('Invalid saved channels.');
        return data.map((entry: unknown) => {
            if (!Post2Push.isObject(entry) || typeof entry.name !== 'string' || typeof entry.secret !== 'string') {
                throw new Error('Invalid saved channel.');
            }
            return Post2Push.channel(entry.name, entry.secret);
        });
    }

    function remember(channel: Post2Push.Channel): void {
        const channels = readChannels().filter(saved => saved.name !== channel.name);
        localStorage.setItem(channelsKey, JSON.stringify([...channels, channel]));
    }

    const broker = new Post2Push.Broker(fetch.bind(globalThis), readTokens, writeTokens);
    const channelIcons = new Map<string, Promise<string | undefined>>();

    function registration(): Promise<ServiceWorkerRegistration> {
        if (!registrationPromise) {
            registrationPromise = navigator.serviceWorker.register(`${Post2Push.apiUrl}/public/worker.js`, { scope: Post2Push.scope })
                .then(async registered => {
                    if (!registered.active) await navigator.serviceWorker.ready;
                    return registered;
                }).catch((error: unknown) => {
                    registrationPromise = undefined;
                    throw error;
                });
        }
        return registrationPromise;
    }

    async function updatePush(): Promise<string> {
        if (!window.isSecureContext || !('Notification' in window) || !('PushManager' in window) || !navigator.serviceWorker) {
            throw new Error(text.unsupported);
        }
        // Request permission before awaiting anything else: iOS requires the click's user activation.
        const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (permission !== 'granted') throw new Error(text.permission);
        const registered = await registration();
        let subscription = await registered.pushManager.getSubscription();
        if (subscription?.expirationTime !== null && subscription?.expirationTime !== undefined &&
            subscription.expirationTime <= Date.now()) {
            await subscription.unsubscribe();
            subscription = null;
        }
        subscription ??= await registered.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: Post2Push.vapidKey(Post2Push.publicVapidKey)
        });
        return broker.updateClient(subscription.toJSON(), Post2Push.browserName(navigator.userAgent));
    }

    async function operation(action: () => Promise<void>): Promise<void> {
        if (busy) return;
        busy = true;
        feedback(text.working);
        setBusy();
        try {
            await action();
        } catch (error) {
            feedback(text.error + errorText(error), true);
        } finally {
            busy = false;
            setBusy();
        }
    }

    function setBusy(): void {
        document.querySelectorAll<HTMLButtonElement>('button[data-operation]').forEach(button => { button.disabled = busy; });
    }

    async function subscribe(channel: Post2Push.Channel, token: string): Promise<void> {
        await broker.subscribe(channel, token);
        updateInvitationStatus(channel.name, true);
        try {
            remember(channel);
        } catch (error) {
            throw new Error(text.storageWarning + errorText(error));
        }
    }

    async function reconnect(channels: Post2Push.Channel[]): Promise<void> {
        const token = await updatePush();
        const failures: string[] = [];
        for (const channel of channels) {
            try {
                await subscribe(channel, token);
            } catch (error) {
                failures.push(`${channel.name}: ${errorText(error)}`);
            }
        }
        renderChannels();
        feedback(failures.length ? `${text.failedChannels}\n${failures.join('\n')}` : text.reconnected, failures.length > 0);
    }

    function button(label: string, action: () => void, className = 'secondary'): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.className = className;
        button.addEventListener('click', action);
        return button;
    }

    function logo(url: string | undefined): HTMLImageElement {
        const image = document.createElement('img');
        image.src = url ?? './icon_128.png';
        image.alt = '';
        image.className = 'logo';
        image.referrerPolicy = 'no-referrer';
        image.addEventListener('error', () => { image.hidden = true; }, { once: true });
        return image;
    }

    function channelLogo(name: string): HTMLImageElement {
        const image = logo(undefined);
        let icon = channelIcons.get(name);
        if (!icon) {
            icon = broker.channelIcon(name).catch((error: unknown) => {
                // An unknown channel keeps the default logo; other failures are retried on the next render.
                if (error instanceof Post2Push.ApiError && error.status === 404) return undefined;
                channelIcons.delete(name);
                console.warn(`Unable to load the logo of channel ${name}:`, error);
                return undefined;
            });
            channelIcons.set(name, icon);
        }
        void icon.then(url => { if (url) image.src = url; });
        return image;
    }

    function renderChannels(): void {
        const channels = readChannels();
        const container = element('channel-list', HTMLElement);
        container.replaceChildren();
        element('reconnect', HTMLButtonElement).hidden = !channels.length;
        element('no-channels', HTMLElement).hidden = !!channels.length;
        for (const channel of channels) {
            const row = document.createElement('li');
            row.className = 'channel-row';
            const name = document.createElement('strong');
            name.textContent = channel.name;
            const retry = button(text.reconnectOne, () => { void operation(() => reconnect([channel])); });
            retry.dataset.operation = '';
            const forget = button(text.forget, () => {
                if (!confirm(text.forgetConfirm)) return;
                void operation(async () => {
                    await broker.unsubscribe(channel.name);
                    updateInvitationStatus(channel.name, false);
                    localStorage.setItem(channelsKey, JSON.stringify(readChannels().filter(saved => saved.name !== channel.name)));
                    renderChannels();
                    feedback(text.unsubscribed);
                });
            }, 'quiet');
            forget.dataset.operation = '';
            row.append(channelLogo(channel.name), name, retry, forget);
            container.append(row);
        }
        setBusy();
    }

    async function renderHistory(reportErrors = true): Promise<void> {
        try {
            const entries = await Post2Push.history('list');
            const signature = JSON.stringify(entries.map(entry => entry.id));
            if (signature === renderedHistory) return;
            const container = element('history', HTMLElement);
            container.replaceChildren();
            element('empty', HTMLElement).hidden = !!entries.length;
            element('clear', HTMLButtonElement).hidden = !entries.length;
            element('history-count', HTMLElement).textContent = String(entries.length);
            for (const entry of entries) {
                const card = document.createElement('article');
                card.className = 'notification';
                const content = document.createElement('div');
                content.className = 'notification-content';
                const heading = document.createElement('h3');
                const target = Post2Push.target(entry);
                if (target) {
                    const link = document.createElement('a');
                    link.href = target;
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = entry.title;
                    heading.append(link);
                } else heading.textContent = entry.title;
                const time = document.createElement('time');
                time.dateTime = new Date(entry.receivedAt).toISOString();
                time.textContent = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(entry.receivedAt);
                const body = document.createElement('p');
                body.textContent = entry.body;
                content.append(time, heading, body);
                const actions = document.createElement('div');
                actions.className = 'actions';
                for (const action of entry.actions) {
                    if (action.action === 'dismiss') continue;
                    const link = document.createElement('a');
                    link.href = action.action;
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.className = 'link-button';
                    link.textContent = action.title || text.open;
                    actions.append(link);
                }
                content.append(actions);
                const remove = button('×', () => {
                    void operation(async () => {
                        await Post2Push.history('delete', entry.id);
                        await renderHistory(false);
                        await notifyHistory();
                        feedback(text.ready);
                    });
                }, 'remove');
                remove.setAttribute('aria-label', text.remove);
                remove.title = text.remove;
                remove.dataset.operation = '';
                card.append(logo(entry.icon), content, remove);
                container.append(card);
            }
            renderedHistory = signature;
            setBusy();
        } catch (error) {
            console.error('Unable to load notification history:', error);
            if (!reportErrors) throw error;
            feedback(text.historyError, true);
        }
    }

    const historyUpdates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('Post2PushHistory') : undefined;
    async function notifyHistory(): Promise<void> {
        historyUpdates?.postMessage('updated');
    }

    function historyMessage(data: unknown): void {
        if (data === 'updated' || (Post2Push.isObject(data) && data.type === 'history-updated')) void renderHistory();
        if (Post2Push.isObject(data) && data.type === 'history-error') feedback(text.historyError, true);
    }

    function field(id: string, key: TextKey, type = 'text', required = false): string {
        return `<label for="${id}" data-i18n="${key}"></label><input id="${id}" type="${type}" ${required ? 'required' : ''} ${type === 'password' ? 'autocomplete="off"' : ''}>`;
    }

    function setup(): void {
        document.documentElement.lang = locale;
        document.title = 'Post2Push';
        element('app', HTMLElement).innerHTML = `
            <header><div class="header-row"><a class="brand" href="./subscribe.html"><img src="./icon_128.png" alt="">Post2Push</a>
            <button id="reconnect" class="secondary" data-operation data-i18n="reconnect" hidden></button></div>
            <p data-i18n="tagline"></p></header>
            <main>
                <div id="feedback" role="status" aria-live="polite" data-kind="neutral" data-i18n="ready"></div>
                <section class="panel inbox" aria-labelledby="inbox-title">
                    <div class="section-heading"><div><span class="eyebrow" data-i18n="lastDay"></span>
                    <h1 id="inbox-title"><span data-i18n="inbox"></span> <span id="history-count" class="count">0</span></h1></div>
                    <button id="clear" class="quiet" data-operation data-i18n="clear" hidden></button></div>
                    <div id="empty" class="empty"><span class="empty-symbol" aria-hidden="true">✓</span><h2 data-i18n="empty"></h2><p data-i18n="emptyHint"></p></div>
                    <div id="history"></div><p class="hint" data-i18n="oldHistory"></p>
                </section>
                <section class="panel subscription-panel" aria-labelledby="subscribe-title">
                    <h2 id="subscribe-title" data-i18n="subscribe"></h2>
                    <div id="invitation" hidden><p data-i18n="invitation"></p><div id="invite-channel" class="invite-channel"></div>
                    <p id="invite-status" role="status" data-i18n="alreadySubscribed" hidden></p>
                    <button id="show-inbox" class="secondary" data-i18n="showInbox"></button>
                    <button id="manual" class="quiet" data-i18n="manual"></button></div>
                    <form id="subscribe-form">
                        <div id="manual-fields">${field('channel', 'channel', 'text', true)}${field('secret', 'secret', 'password')}</div>
                        <p class="hint" data-i18n="privacy"></p><p class="hint" data-i18n="help"></p>
                        <div class="actions"><button id="subscribe-button" type="submit" data-operation data-i18n="subscribe"></button>
                        <button type="button" id="make-link" class="secondary" data-operation data-i18n="link"></button></div>
                    </form>
                    <div id="link-result" hidden><p class="hint" data-i18n="linkWarning"></p><label for="subscription-link" data-i18n="link"></label><input id="subscription-link" readonly></div>
                </section>
                <section class="panel" aria-labelledby="channels-title">
                    <div class="section-heading"><h2 id="channels-title" data-i18n="channels"></h2></div>
                    <p id="no-channels" class="hint" data-i18n="noChannels"></p><ul id="channel-list"></ul>
                </section>
                ${document.body.dataset.tools === 'true' ? `
                <details class="panel tools"><summary data-i18n="tools"></summary>
                    <form id="create-form"><h2 data-i18n="create"></h2>${field('create-channel', 'channel', 'text', true)}
                    ${field('create-secret', 'secret', 'password')}${field('create-icon', 'icon', 'url')}
                    ${field('creation-secret', 'creationSecret', 'password', true)}
                    <button type="submit" data-operation data-i18n="create"></button><pre id="create-result"></pre></form>
                    <form id="post-form"><h2 data-i18n="post"></h2>${field('post-channel', 'channel', 'text', true)}
                    ${field('push-secret', 'pushSecret', 'password', true)}${field('post-title', 'title', 'text', true)}
                    <label for="post-body" data-i18n="body"></label><textarea id="post-body" required></textarea>
                    ${field('post-url', 'actionUrl', 'url')}<label class="checkbox"><input type="checkbox" id="persistent"><span data-i18n="persistent"></span></label>
                    <button type="submit" data-operation data-i18n="post"></button></form>
                </details>` : ''}
            </main><footer><a href="./api/" data-i18n="reference"></a></footer>`;
        document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(node => {
            const key = node.dataset.i18n;
            if (key && Object.hasOwn(text, key)) node.textContent = text[key as TextKey];
        });

        element('subscribe-form', HTMLFormElement).addEventListener('submit', event => {
            event.preventDefault();
            void operation(async () => {
                invitationChanged = true;
                const selected = Post2Push.channel(value('channel'), value('secret'));
                const token = await updatePush();
                await subscribe(selected, token);
                showSubscriptionStatus(!element('invitation', HTMLElement).hidden);
                delete document.body.dataset.invitation;
                renderChannels();
                feedback(text.subscribed);
            });
        });
        element('reconnect', HTMLButtonElement).addEventListener('click', () => {
            void operation(() => reconnect(readChannels()));
        });
        element('clear', HTMLButtonElement).addEventListener('click', () => {
            if (!confirm(text.clearConfirm)) return;
            void operation(async () => {
                await Post2Push.history('clear');
                await renderHistory(false);
                await notifyHistory();
                feedback(text.ready);
            });
        });
        element('manual', HTMLButtonElement).addEventListener('click', () => {
            invitationChanged = true;
            element('invitation', HTMLElement).hidden = true;
            delete document.body.dataset.invitation;
            element('manual-fields', HTMLElement).hidden = false;
            element('make-link', HTMLButtonElement).hidden = false;
            showSubscriptionStatus(false);
            element('channel', HTMLInputElement).focus();
        });
        element('show-inbox', HTMLButtonElement).addEventListener('click', () => {
            delete document.body.dataset.invitation;
            element('inbox-title', HTMLElement).scrollIntoView?.();
        });
        element('make-link', HTMLButtonElement).addEventListener('click', () => {
            void operation(async () => {
                const selected = Post2Push.channel(value('channel'), value('secret'));
                const params = new URLSearchParams({ channel: selected.name });
                if (selected.secret) params.set('secret', selected.secret);
                element('subscription-link', HTMLInputElement).value = `${Post2Push.apiUrl}/public/subscribe.html#${params}`;
                element('link-result', HTMLElement).hidden = false;
                feedback(text.linkWarning);
            });
        });
        element('subscription-link', HTMLInputElement).addEventListener('click', event => {
            if (event.currentTarget instanceof HTMLInputElement) event.currentTarget.select();
        });

        if (document.body.dataset.tools === 'true') setupTools();
        try {
            const invite = Post2Push.subscriptionLink(location.search, location.hash);
            if (invite) {
                if (!window.matchMedia?.('(display-mode: standalone)').matches &&
                    !('standalone' in navigator && navigator.standalone === true)) {
                    document.body.dataset.invitation = 'true';
                }
                element('channel', HTMLInputElement).value = invite.name;
                element('secret', HTMLInputElement).value = invite.secret;
                const name = document.createElement('strong');
                name.textContent = invite.name;
                element('invite-channel', HTMLElement).append(channelLogo(invite.name), name);
                element('invitation', HTMLElement).hidden = false;
                element('manual-fields', HTMLElement).hidden = true;
                element('make-link', HTMLButtonElement).hidden = true;
                const url = new URL(location.href);
                for (const key of ['channel', 'secret', 'icon']) url.searchParams.delete(key);
                if (new URLSearchParams(url.hash.slice(1)).has('channel')) url.hash = '';
                window.history.replaceState(null, '', url);
                void broker.isSubscribed(invite).then(subscribed => {
                    if (invitationChanged) return;
                    showSubscriptionStatus(subscribed);
                    if (subscribed) delete document.body.dataset.invitation;
                }).catch((error: unknown) => {
                    if (!invitationChanged) feedback(text.error + errorText(error), true);
                });
            }
            renderChannels();
        } catch (error) {
            feedback(text.error + errorText(error), true);
        }
        if (navigator.serviceWorker && window.isSecureContext) {
            navigator.serviceWorker.addEventListener('message', event => {
                historyMessage(event.data);
            });
            navigator.serviceWorker.startMessages?.();
            void registration().catch((error: unknown) => feedback(text.error + errorText(error), true));
        }
        historyUpdates?.addEventListener('message', event => { historyMessage(event.data); });
        window.addEventListener('storage', event => {
            if (event.key === channelsKey) {
                try { renderChannels(); } catch (error) { feedback(text.error + errorText(error), true); }
            }
        });
        window.addEventListener('pageshow', () => { void renderHistory(); });
        window.addEventListener('focus', () => { void renderHistory(); });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) void renderHistory(); });
        setInterval(() => { if (!document.hidden) void renderHistory(); }, 30_000);
        void renderHistory();
    }

    function showSubscriptionStatus(subscribed: boolean): void {
        element('invite-status', HTMLElement).hidden = !subscribed;
        element('subscribe-button', HTMLButtonElement).textContent = subscribed ? text.reconnectOne : text.subscribe;
    }

    function updateInvitationStatus(channelName: string, subscribed: boolean): void {
        if (!element('invitation', HTMLElement).hidden && value('channel') === channelName) {
            invitationChanged = true;
            showSubscriptionStatus(subscribed);
        }
    }

    function setupTools(): void {
        element('create-form', HTMLFormElement).addEventListener('submit', event => {
            event.preventDefault();
            void operation(async () => {
                const selected = Post2Push.channel(value('create-channel'), value('create-secret'));
                const response = await broker.json('/channels', 'POST', {
                    Name: selected.name, SubscriptionSecret: selected.secret, IconUrl: Post2Push.httpUrl(value('create-icon')) ?? '',
                    ChannelCreationSecret: value('creation-secret')
                });
                element('create-result', HTMLElement).textContent = JSON.stringify(response, null, 2);
                feedback(text.created);
            });
        });
        element('post-form', HTMLFormElement).addEventListener('submit', event => {
            event.preventDefault();
            void operation(async () => {
                const channel = Post2Push.channel(value('post-channel'));
                await broker.json(`/channels/${encodeURIComponent(channel.name)}/push`, 'POST', {
                    PushSecret: value('push-secret'), MessageTitle: value('post-title'),
                    MessageContent: element('post-body', HTMLTextAreaElement).value,
                    MessageIsPersistent: element('persistent', HTMLInputElement).checked, ActionUrl: value('post-url')
                });
                feedback(text.sent);
            });
        });
    }

    setup();
}
