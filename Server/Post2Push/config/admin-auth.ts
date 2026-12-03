import { requiredEnvironment } from './environment';

export interface AdminAuthConfig {
    issuer: string;
    clientId: string;
    clientSecret: string;
    adminGroup: string;
    callbackUrl: string;
}

export function readAdminAuthConfig(applicationUrl: string): AdminAuthConfig {
    const issuer = new URL(requiredEnvironment('OIDC_ISSUER'));
    if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) {
        throw new Error('OIDC_ISSUER must be an HTTPS issuer URL without credentials, query, or fragment.');
    }
    if (!applicationUrl || applicationUrl.startsWith('/') || applicationUrl.includes('//') || /[?#\\@\s]/.test(applicationUrl)) {
        throw new Error('APP_URL must contain the application host and optional base path.');
    }
    const callbackUrl = new URL('https://' + applicationUrl.replace(/\/+$/, '') + '/manage/callback');
    return {
        issuer: issuer.href,
        clientId: requiredEnvironment('OIDC_CLIENT_ID'),
        clientSecret: requiredEnvironment('OIDC_CLIENT_SECRET'),
        adminGroup: requiredEnvironment('OIDC_ADMIN_GROUP'),
        callbackUrl: callbackUrl.href
    };
}
