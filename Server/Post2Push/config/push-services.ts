/** Hosts of the push services used by current browsers (Chromium/FCM, Firefox, Safari, Edge). */
export const defaultPushServiceHosts: readonly string[] = [
    'fcm.googleapis.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com',
    '*.notify.windows.com'
];

const hostPattern = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * Parses a comma-separated list of allowed push-service hosts. `default` expands to the
 * built-in list, `*` allows every host, `*.example.com` allows all subdomains of
 * example.com, and a host with a port (`push.example.com:8443`) allows that port.
 */
export function parsePushServiceHosts(value: string): readonly string[] {
    const hosts = new Set<string>();
    for (const entry of value.split(',').map(item => item.trim().toLowerCase()).filter(item => item !== '')) {
        if (entry === 'default') {
            defaultPushServiceHosts.forEach(host => hosts.add(host));
        }
        else if (entry === '*' || hostPattern.test(entry)) {
            const port = entry.includes(':') ? Number(entry.split(':')[1]) : undefined;
            if (port !== undefined && (port < 1 || port > 65535)) {
                throw new Error('Invalid port in PUSH_SERVICE_HOSTS: ' + entry);
            }
            // URL.host omits the default https port, so normalize it away for matching.
            hosts.add(port === 443 ? entry.replace(/:443$/, '') : entry);
        }
        else {
            throw new Error('Invalid push service host in PUSH_SERVICE_HOSTS: ' + entry);
        }
    }
    if (hosts.size === 0) {
        throw new Error('PUSH_SERVICE_HOSTS must contain at least one host');
    }
    return [...hosts];
}
