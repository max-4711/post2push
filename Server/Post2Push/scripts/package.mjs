import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function publicConfiguration(environment) {
    const values = {};
    for (const name of ['APP_URL', 'BASE_ROUTE', 'VAPID_PUBLIC_KEY']) {
        const value = environment[name];
        if (!value || value.trim() !== value) {
            throw new Error(`Missing or invalid deployment variable: ${name}`);
        }
        values[name] = value;
    }
    if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(values.BASE_ROUTE)) {
        throw new Error('BASE_ROUTE must be a path without leading or trailing slashes.');
    }
    const url = new URL(`https://${values.APP_URL}`);
    if (url.username || url.password || url.search || url.hash ||
        url.pathname !== `/${values.BASE_ROUTE}` ||
        url.href !== `https://${values.APP_URL}`) {
        throw new Error('APP_URL must be a hostname (optionally with a port) followed by /BASE_ROUTE, without a scheme or trailing slash.');
    }
    if (!/^[A-Za-z0-9_-]{87}$/.test(values.VAPID_PUBLIC_KEY) ||
        Buffer.from(values.VAPID_PUBLIC_KEY, 'base64url')[0] !== 4) {
        throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 public key encoded as base64url.');
    }
    return values;
}

export function configurePublicFile(name, content, configuration) {
    const { APP_URL, BASE_ROUTE, VAPID_PUBLIC_KEY } = configuration;
    if (name === 'manifest.json') {
        const manifest = JSON.parse(content);
        manifest.id = `/${BASE_ROUTE}/public/`;
        return JSON.stringify(manifest, null, 2) + '\n';
    }
    const result = content
        .replaceAll('PIPELINE_INSERT_APP_URL', APP_URL)
        .replaceAll('PIPELINE_INSERT_PUBLICVAPIDKEY', VAPID_PUBLIC_KEY)
        .replaceAll('/post2push/public/', `/${BASE_ROUTE}/public/`);
    if (result.includes('PIPELINE_INSERT_')) {
        throw new Error(`Unresolved deployment placeholder in ${name}`);
    }
    return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const configuration = publicConfiguration(process.env);
    cpSync('public', 'dist/public', { recursive: true });
    for (const name of readdirSync('dist/public')) {
        if (/\.(js|html|json)$/.test(name)) {
            const path = `dist/public/${name}`;
            writeFileSync(path, configurePublicFile(name, readFileSync(path, 'utf8'), configuration));
        }
    }
    for (const name of ['package.json', 'package-lock.json']) {
        cpSync(name, `dist/${name}`);
    }
}
