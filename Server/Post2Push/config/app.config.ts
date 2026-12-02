import { requiredEnvironment } from './environment';

class AppConfig {
    public channelcreationsecret: string;
    public publicVapidKey: string;
    public privateVapidKey: string;
    public vapidContactInfo: string;
    public baseRoute: string;
    public applicationUrl: string;

    constructor() {
        this.channelcreationsecret = requiredEnvironment('CHANNEL_CREATION_SECRET');
        this.publicVapidKey = requiredEnvironment('VAPID_PUBLIC_KEY');
        this.privateVapidKey = requiredEnvironment('VAPID_PRIVATE_KEY');
        this.vapidContactInfo = "mailto:" + requiredEnvironment('VAPID_CONTACT_INFO');
        this.baseRoute = "/" + requiredEnvironment('BASE_ROUTE');
        this.applicationUrl = requiredEnvironment('APP_URL');
    }
}

export = AppConfig;