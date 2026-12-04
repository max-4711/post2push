import { optionalEnvironment, requiredEnvironment } from './environment';
import { parsePushServiceHosts } from './push-services';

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

    constructor() {
        this.channelcreationsecret = requiredEnvironment('CHANNEL_CREATION_SECRET');
        this.publicVapidKey = requiredEnvironment('VAPID_PUBLIC_KEY');
        this.privateVapidKey = requiredEnvironment('VAPID_PRIVATE_KEY');
        this.vapidContactInfo = "mailto:" + requiredEnvironment('VAPID_CONTACT_INFO');
        this.baseRoute = "/" + requiredEnvironment('BASE_ROUTE');
        this.applicationUrl = requiredEnvironment('APP_URL');
        this.pushServiceHosts = parsePushServiceHosts(optionalEnvironment('PUSH_SERVICE_HOSTS', 'default'));
        const trustProxy = optionalEnvironment('TRUST_PROXY', '').trim();
        this.trustProxy = trustProxy === '' ? undefined : /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy;
    }
}

export = AppConfig;