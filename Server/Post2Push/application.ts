import express = require('express');
import path = require('path');
import { errorHandler, notFound } from './http/errors';
import { createRateLimiting, defaultRateLimits, RateLimits } from './http/rate-limit';
import { createBaseRouter } from './routes/base';
import { createChannelRouter } from './routes/channels';
import { createClientRouter } from './routes/clients';
import { createManagementRouter } from './routes/management';
import { createMetricsRouter } from './routes/metrics';
import type { createAdminAuth } from './http/admin-auth';
import type { RouteDependencies } from './routes/shared';
import { createSubscriptionRouter } from './routes/subscriptions';

export interface ApplicationDependencies extends RouteDependencies {
    adminAuth?: ReturnType<typeof createAdminAuth>;
    /** Express `trust proxy` setting used to determine client addresses; undefined trusts no proxy. */
    trustProxy?: number | string;
    rateLimits?: RateLimits;
}

/** Builds the Express application without opening a port, so tests can inject fakes. */
export function createApp(dependencies: ApplicationDependencies): express.Express {
    const { baseRoute } = dependencies.config;
    const app = express();
    app.disable('x-powered-by');
    if (dependencies.trustProxy !== undefined) {
        app.set('trust proxy', dependencies.trustProxy);
    }
    const rateLimiting = createRateLimiting(dependencies.rateLimits ?? defaultRateLimits);

    app.use((_req, res, next) => {
        res.header('X-Content-Type-Options', 'nosniff');
        res.header('X-Frame-Options', 'DENY');
        res.header('Referrer-Policy', 'no-referrer');
        next();
    });
    if (dependencies.activity?.management) {
        if (!dependencies.adminAuth) throw new Error('Management requires OIDC authentication');
        app.use(baseRoute + '/manage', createManagementRouter(dependencies, dependencies.adminAuth));
    }
    if (dependencies.activity?.metricsToken) app.use(baseRoute + '/metrics', createMetricsRouter(dependencies));
    app.use((_req, res, next) => {
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
        res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, PUT, PATCH, OPTIONS, HEAD');
        next();
    });
    app.use(express.json());
    app.use(baseRoute + '/public', express.static(path.join(__dirname, 'public')));

    // Routes that check secrets; clients failing too often are temporarily blocked from them.
    app.delete([baseRoute, baseRoute + '/'], rateLimiting.failedAuthentication);
    app.use([baseRoute + '/channels', baseRoute + '/subscriptions'], rateLimiting.failedAuthentication);
    app.post([baseRoute + '/clients', baseRoute + '/clients/'], rateLimiting.clientRegistration);

    app.use(baseRoute + '/', createBaseRouter(dependencies));
    app.use(baseRoute + '/channels', createChannelRouter(dependencies));
    app.use(baseRoute + '/clients', createClientRouter(dependencies));
    app.use(baseRoute + '/subscriptions', createSubscriptionRouter(dependencies));

    app.use(notFound);
    app.use(errorHandler);
    return app;
}
