import express = require('express');
import { secretsEqual } from '../helpers/tokens';
import { asyncHandler, HttpError } from '../http/errors';
import type { RouteDependencies } from './shared';

const metrics = [
    { key: 'pushes', name: 'pushes', help: 'Completed authorized channel pushes, including pushes with no recipients.' },
    { key: 'accepted', name: 'deliveries_accepted', help: 'Recipient notifications accepted by a push service.' },
    { key: 'errors', name: 'deliveries_failed', help: 'Recipient notifications that were not accepted.' }
] as const;

interface CounterRow {
    channel_name: string;
    pushes: string;
    accepted: string;
    errors: string;
}

function exposition(rows: CounterRow[]): string {
    const lines: string[] = [];
    for (const { key, name, help } of metrics) {
        const total = 'post2push_' + name + '_total';
        const byChannel = 'post2push_channel_' + name + '_total';
        lines.push('# HELP ' + total + ' ' + help, '# TYPE ' + total + ' counter',
            total + ' ' + rows.reduce((sum, row) => sum + BigInt(row[key]), 0n),
            '# HELP ' + byChannel + ' ' + help + ' By channel.', '# TYPE ' + byChannel + ' counter');
        for (const row of rows) {
            const label = row.channel_name.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
            lines.push(byChannel + '{channel="' + label + '"} ' + BigInt(row[key]));
        }
    }
    return lines.join('\n') + '\n';
}

/**
 * @openapi
 * components:
 *   securitySchemes:
 *     metricsBearer:
 *       type: http
 *       scheme: bearer
 */
export function createMetricsRouter({ activity, database }: RouteDependencies): express.Router {
    const router = express.Router();
    /**
     * @openapi
     * /metrics:
     *   get:
     *     tags: [Service]
     *     summary: Scrape cumulative broker counters
     *     description: Returns completed pushes and per-recipient delivery outcomes, globally and by channel, recorded while the metrics token was configured.
     *     security:
     *       - metricsBearer: []
     *     responses:
     *       '200':
     *         description: Prometheus text exposition format, version 0.0.4.
     *         content:
     *           text/plain:
     *             schema:
     *               type: string
     *       '401':
     *         $ref: '#/components/responses/Unauthorized'
     *       '404':
     *         description: Metrics are disabled.
     *       '500':
     *         $ref: '#/components/responses/ServerError'
     */
    router.get('/', asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!activity?.metricsToken) throw new HttpError(404, 'Metrics disabled');
        const token = /^Bearer +(\S+)$/i.exec(req.get('Authorization') ?? '')?.[1];
        if (!token || !secretsEqual(token, activity.metricsToken)) {
            res.set('WWW-Authenticate', 'Bearer');
            throw new HttpError(401, 'Invalid metrics token');
        }
        // mysql2 otherwise converts BIGINT to a JS number, losing precision above 2^53.
        const rows = await database.query<CounterRow[]>(
            'SELECT channel_name, CAST(pushes AS CHAR) AS pushes, CAST(accepted AS CHAR) AS accepted, CAST(errors AS CHAR) AS errors FROM push_activity_counter ORDER BY channel_name');
        res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(exposition(rows));
    }));
    return router;
}
