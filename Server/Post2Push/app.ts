import AppConfig = require('./config/app.config');
import DbConfig = require('./config/db.config');
import { createApp } from './application';
import { createMysqlDatabase } from './database';
import { createWebPushSender } from './push';
import { createAdminAuth } from './http/admin-auth';

const config = new AppConfig();
const app = createApp({
    config,
    activity: config.activity,
    adminAuth: config.adminAuth && createAdminAuth(config.adminAuth),
    database: createMysqlDatabase(new DbConfig()),
    sendPush: createWebPushSender(config),
    trustProxy: config.trustProxy
});

let port = 60000;
if (process.env.PORT !== undefined) {
    port = Number(process.env.PORT);
    console.log("Using port " + port + " configured in environment variable 'PORT'.");
}

const server = app.listen(port, () => {
    const address = server.address();
    console.log('Startup complete, listening on ' + (typeof address === 'string' ? address : address?.port) + '.');
});
