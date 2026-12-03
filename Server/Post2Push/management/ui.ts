(() => {
    function element(id: string) {
        const el = document.getElementById(id);
        if (!el) throw new Error('Missing dashboard control: ' + id);
        return el;
    }
    function select(id: string) {
        const el = element(id);
        if (!(el instanceof HTMLSelectElement)) throw new Error('Expected select: ' + id);
        return el;
    }
    function input(id: string) {
        const el = element(id);
        if (!(el instanceof HTMLInputElement)) throw new Error('Expected input: ' + id);
        return el;
    }
    const main = element('dashboard');
    const channels = select('channels');
    const status = element('status');
    let channelCursor: string | null = null;
    let memberCursor: string | null = null;
    let logCursor: string | null = null;

    async function run(action: () => Promise<void>) {
        if (main.inert) return;
        main.inert = true;
        status.textContent = 'Loading…';
        try {
            await action();
            status.textContent = 'Ready.';
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : 'Request failed.';
        } finally {
            main.inert = false;
        }
    }
    function on(id: string, event: string, action: () => Promise<void>) {
        element(id).addEventListener(event, e => {
            e.preventDefault();
            void run(action);
        });
    }
    function object(value: unknown): Record<string, unknown> {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid dashboard response');
        return Object.fromEntries(Object.entries(value));
    }
    function text(value: unknown): string {
        if (typeof value !== 'string') throw new Error('Invalid text in dashboard response');
        return value;
    }
    function count(value: unknown): number {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid dashboard count');
        return value;
    }
    async function request(url: string, method = 'GET', body?: Record<string, string>) {
        const res = await fetch(url, { method, headers: body && { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        if (res.status === 401) {
            location.assign('login');
            throw new Error('Session expired.');
        }
        if (res.status === 204) return {};
        const data = object(await res.json());
        if (!res.ok) throw new Error(typeof data.Error === 'string' ? data.Error : 'Request failed: ' + res.status);
        return data;
    }
    async function loadPage(url: string, render: (row: Record<string, unknown>) => void) {
        const data = await request(url);
        if (!Array.isArray(data.rows)) throw new Error('Missing dashboard rows');
        for (const row of data.rows) render(object(row));
        return data.next === null ? null : text(data.next);
    }
    const windowParam = () => 'window=' + encodeURIComponent(select('window').value);
    const channelUrl = () => 'channels/' + encodeURIComponent(channels.value);
    const after = (value: string | null) => value ? '?after=' + encodeURIComponent(value) : '';
    async function logs(more = false) {
        const list = element('logs');
        if (!more) list.replaceChildren();
        logCursor = await loadPage('notifications?' + windowParam() + (more && logCursor ? '&before=' + encodeURIComponent(logCursor) : ''), row => {
            const item = document.createElement('li');
            item.textContent = `${new Date(text(row.time)).toLocaleString()} · ${text(row.channel)} · ${text(row.title)} — ${count(row.accepted)} accepted, ${count(row.errors)} errors`;
            list.append(item);
        });
        element('log-state').textContent = list.childElementCount ? '' : 'No notifications logged in this window.';
        element('more-logs').hidden = !logCursor;
    }
    async function activity() {
        element('more-logs').hidden = true;
        element('logs').replaceChildren();
        element('log-state').textContent = '';
        element('summary').textContent = '';
        const meter = element('acceptance');
        meter.hidden = true;
        const data = await request('activity?' + windowParam());
        const accepted = count(data.accepted), errors = count(data.errors), attempts = accepted + errors;
        const rate = attempts ? `${(accepted / attempts * 100).toFixed(1)}% accepted` : 'no delivery attempts';
        element('summary').textContent = `${count(data.pushes)} channel pushes · ${accepted} accepted · ${errors} errors · ${rate}`;
        if (meter instanceof HTMLMeterElement && attempts) {
            meter.value = accepted / attempts;
            meter.hidden = false;
        }
        if (data.logging === true) await logs();
        else element('log-state').textContent = 'Notification logging is disabled. Aggregate counts do not require it.';
    }
    async function members(more = false) {
        const list = element('members');
        if (!more) list.replaceChildren();
        const url = channelUrl() + '/members';
        memberCursor = await loadPage(url + (more ? after(memberCursor) : ''), row => {
            const id = text(row.id);
            const label = `${row.name === null ? 'Unnamed client' : text(row.name)} (${id.slice(0, 10)})`;
            const item = document.createElement('li'), remove = document.createElement('button');
            remove.textContent = 'Remove';
            remove.addEventListener('click', () => void run(async () => {
                if (!confirm(`Remove ${label} from ${channels.value}?`)) return;
                await request(url + '/' + encodeURIComponent(id), 'DELETE');
                await members();
            }));
            item.append(label + ' ', remove);
            list.append(item);
        });
        if (!list.childElementCount) list.textContent = 'No memberships.';
        element('more-members').hidden = !memberCursor;
    }
    async function selected() {
        element('editor').hidden = !channels.value;
        input('secret').value = '';
        input('icon').value = channels.selectedOptions[0]?.dataset.icon ?? '';
        element('delete-channel').hidden = channels.value.toLowerCase() === 'testchannel';
        if (channels.value) await members();
    }
    async function loadChannels(more = false) {
        if (!more) channels.replaceChildren();
        channelCursor = await loadPage('channels' + (more ? after(channelCursor) : ''), row => {
            const opt = new Option(text(row.name), text(row.name));
            opt.dataset.icon = row.icon === null ? '' : text(row.icon);
            channels.add(opt);
        });
        element('more-channels').hidden = !channelCursor;
        if (!more) await selected();
    }

    on('window', 'change', activity);
    on('refresh', 'click', activity);
    on('more-logs', 'click', () => logs(true));
    on('more-channels', 'click', () => loadChannels(true));
    on('more-members', 'click', () => members(true));
    on('channels', 'change', selected);
    on('edit-icon', 'submit', async () => {
        const icon = input('icon').value;
        await request(channelUrl(), 'PATCH', { IconUrl: icon });
        const option = channels.selectedOptions[0];
        if (option) option.dataset.icon = icon;
    });
    on('edit-secret', 'submit', async () => {
        await request(channelUrl(), 'PATCH', { SubscriptionSecret: input('secret').value });
        input('secret').value = '';
    });
    on('clear-secret', 'click', async () => {
        if (confirm(`Allow anyone to subscribe to ${channels.value}?`)) await request(channelUrl(), 'PATCH', { SubscriptionSecret: '' });
    });
    on('delete-channel', 'click', async () => {
        if (prompt('To permanently delete this channel and all its memberships, type its exact name:') !== channels.value) return;
        await request(channelUrl(), 'DELETE');
        await loadChannels();
    });
    on('logout', 'click', async () => {
        await request('logout', 'POST');
        main.replaceChildren();
        main.textContent = 'Signed out of Post2Push. Your single sign-on session may still be active.';
    });
    void run(async () => { await loadChannels(); await activity(); });
})();
