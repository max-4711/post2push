import { randomBytes } from 'node:crypto';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import * as oidc from 'openid-client';
import type { AdminAuthConfig } from '../config/admin-auth';
import { asyncHandler, HttpError } from './errors';

const flowCookie = '__Secure-p2p-admin-flow';
const sessionCookie = '__Secure-p2p-admin-session';
const flowLifetime = 5 * 60_000;
const sessionLifetime = 60 * 60_000;

/** Entries are inserted in expiry order; neither expired nor evicted IDs grant access. */
class ExpiringStore<T> {
    private readonly entries = new Map<string, { value: T; expires: number }>();
    constructor(private readonly lifetime: number, private readonly limit: number) {}

    add(value: T): string {
        const now = Date.now();
        for (const [key, entry] of this.entries) {
            if (entry.expires > now && this.entries.size < this.limit) break;
            this.entries.delete(key);
        }
        const key = randomBytes(32).toString('base64url');
        this.entries.set(key, { value, expires: now + this.lifetime });
        return key;
    }

    get(key: string): T | undefined {
        const entry = this.entries.get(key);
        if (entry && entry.expires > Date.now()) return entry.value;
        this.delete(key);
        return undefined;
    }

    delete(key: string): void {
        this.entries.delete(key);
    }
}

function cookie(req: Request, name: string): string {
    const prefix = name + '=';
    const matches = (req.headers.cookie ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(prefix));
    return matches.length === 1 ? matches[0]?.slice(prefix.length) ?? '' : '';
}

export function createAdminAuth(config: AdminAuthConfig) {
    const callbackUrl = new URL(config.callbackUrl);
    const root = new URL('./', callbackUrl).pathname;
    const options: CookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: root.slice(0, -1) };
    const sessions = new ExpiringStore<true>(sessionLifetime, 4096);
    const flows = new ExpiringStore<{ state: string; nonce: string; verifier: string }>(flowLifetime, 4096);
    let discovery: Promise<oidc.Configuration> | undefined;
    function provider(): Promise<oidc.Configuration> {
        discovery ??= oidc.discovery(new URL(config.issuer), config.clientId, config.clientSecret,
            oidc.ClientSecretBasic(config.clientSecret), { execute: [oidc.enableNonRepudiationChecks], timeout: 10 }
        ).catch(() => {
            discovery = undefined;
            throw new HttpError(503, 'Identity provider unavailable.');
        });
        return discovery;
    }

    const login = asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const client = await provider();
        const state = oidc.randomState();
        const nonce = oidc.randomNonce();
        const verifier = oidc.randomPKCECodeVerifier();
        const location = oidc.buildAuthorizationUrl(client, {
            response_type: 'code', scope: 'openid groups', redirect_uri: callbackUrl.href, state, nonce,
            code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier)
        });
        flows.delete(cookie(req, flowCookie));
        res.cookie(flowCookie, flows.add({ state, nonce, verifier }), { ...options, maxAge: flowLifetime });
        res.redirect(location.href);
    });

    const callback = asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const id = cookie(req, flowCookie);
        const flow = flows.get(id);
        flows.delete(id);
        res.clearCookie(flowCookie, options);
        if (!flow) throw new HttpError(401, 'Login expired or invalid.');
        const client = await provider();
        const url = new URL(callbackUrl);
        const query = req.originalUrl.indexOf('?');
        url.search = query < 0 ? '' : req.originalUrl.slice(query);
        let groups: unknown;
        try {
            const tokens = await oidc.authorizationCodeGrant(client, url, {
                expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true
            });
            const claims = tokens.claims();
            if (!claims) throw new Error('No identity.');
            groups = claims.groups;
            if (groups === undefined) {
                groups = (await oidc.fetchUserInfo(client, tokens.access_token, claims.sub)).groups;
            }
        } catch {
            throw new HttpError(401, 'Identity provider login failed.');
        }
        if (!Array.isArray(groups) || !groups.every(g => typeof g === 'string') || !groups.includes(config.adminGroup)) {
            throw new HttpError(403, 'Administrator group required.');
        }
        sessions.delete(cookie(req, sessionCookie));
        res.cookie(sessionCookie, sessions.add(true), { ...options, maxAge: sessionLifetime });
        res.redirect(root);
    });

    function authorized(req: Request, res: Response): boolean {
        res.set('Cache-Control', 'no-store');
        if (!sessions.get(cookie(req, sessionCookie))) {
            if (req.method === 'GET' && req.path === '/') res.redirect(root + 'login');
            else res.status(401).json({ Error: 'Administrator login required.' });
            return false;
        }
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== callbackUrl.origin) {
            res.status(403).json({ Error: 'Same-origin request required.' });
            return false;
        }
        return true;
    }

    const requireAdmin: RequestHandler = (req, res, next) => {
        if (authorized(req, res)) next();
    };
    const logout: RequestHandler = (req, res) => {
        if (req.method !== 'POST') {
            res.set('Allow', 'POST').sendStatus(405);
            return;
        }
        if (!authorized(req, res)) return;
        sessions.delete(cookie(req, sessionCookie));
        res.clearCookie(sessionCookie, options);
        res.sendStatus(204);
    };
    return { login, callback, requireAdmin, logout };
}
