import express = require('express');
import path = require('path');
import { errorHandler, notFound } from './http/errors';
import { createBaseRouter } from './routes/base';
import { createChannelRouter } from './routes/channels';
import { createClientRouter } from './routes/clients';
import type { RouteDependencies } from './routes/shared';
import { createSubscriptionRouter } from './routes/subscriptions';

/** Builds the Express application without opening a port, so tests can inject fakes. */
export function createApp(dependencies: RouteDependencies): express.Express {
    const { baseRoute } = dependencies.config;
    const app = express();

    app.use((_req, res, next) => {
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
        res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, PUT, PATCH, OPTIONS, HEAD');
        next();
    });
    app.use(express.json());
    app.use(baseRoute + '/public', express.static(path.join(__dirname, 'public')));

    app.use(baseRoute + '/', createBaseRouter(dependencies));
    app.use(baseRoute + '/channels', createChannelRouter(dependencies));
    app.use(baseRoute + '/clients', createClientRouter(dependencies));
    app.use(baseRoute + '/subscriptions', createSubscriptionRouter(dependencies));

    app.use(notFound);
    app.use(errorHandler);
    return app;
}
