import { optionalEnvironment, requiredEnvironment } from './environment';
import { parsePushServiceHosts } from './push-services';
import { readAdminAuthConfig } from './admin-auth';
import type { ActivityOptions } from '../telemetry';

function enabled(name: string): boolean {
    const value = optionalEnvironment(name, 'false');
    if (value !== 'false' && value !== 'true') throw new Error(name + ' must be true or false');
    return value === 'true';
}

class AppConfig {
    public channelcreationsecret: string;
    public publicVapidKey: string;
    public privateVapidKey: string;
    public vapidContactInfo: string;
    public baseRoute: string;
    public applicationUrl: string;
    /** Allowed hosts of client push endpoints; `*` allows any host. */
    public pushServiceHosts: readonly string[];
    /** Express `trust proxy` setting; undefined trusts no proxy headers. */
    public trustProxy: number | string | undefined;
    public activity: ActivityOptions;
    public adminAuth?: ReturnType<typeof readAdminAuthConfig>;

    constructor() {
        this.channelcreationsecret = requiredEnvironment('CHANNEL_CREATION_SECRET');
        this.publicVapidKey = requiredEnvironment('VAPID_PUBLIC_KEY');
        this.privateVapidKey = requiredEnvironment('VAPID_PRIVATE_KEY');
        this.vapidContactInfo = "mailto:" + requiredEnvironment('VAPID_CONTACT_INFO');
        this.baseRoute = "/" + requiredEnvironment('BASE_ROUTE');
        this.applicationUrl = requiredEnvironment('APP_URL');
        const metricsToken = optionalEnvironment('METRICS_BEARER_TOKEN', '') || undefined;
        if (metricsToken && !/^[A-Za-z0-9._~+/-]{32,}={0,2}$/.test(metricsToken)) {
            throw new Error('METRICS_BEARER_TOKEN must be a bearer token of at least 32 characters');
        }
        this.activity = { management: enabled('MANAGEMENT_ENABLED'), logging: enabled('NOTIFICATION_LOG_ENABLED'), metricsToken };
        if (this.activity.management) this.adminAuth = readAdminAuthConfig(this.applicationUrl);
        this.pushServiceHosts = parsePushServiceHosts(optionalEnvironment('PUSH_SERVICE_HOSTS', 'default'));
        const trustProxy = optionalEnvironment('TRUST_PROXY', '').trim();
        this.trustProxy = trustProxy === '' ? undefined : /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy;
    }
}

export = AppConfig;