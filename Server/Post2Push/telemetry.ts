import { Database, DatabaseError, WriteResult } from './database';
import { HttpError } from './http/errors';

export interface ActivityOptions {
    management: boolean;
    logging: boolean;
    metricsToken?: string;
}

export interface ActivityCounts {
    pushes: number;
    accepted: number;
    errors: number;
}

function checkWindow(hours: number): void {
    if (![1, 24, 168].includes(hours)) throw new HttpError(400, 'Invalid activity window');
}

export async function activitySummary(database: Database, hours: number): Promise<ActivityCounts> {
    checkWindow(hours);
    // Include the current (partial) minute and the 59/1439/10079 previous minutes.
    const now = 'FLOOR(UNIX_TIMESTAMP() / 60) * 60';
    const [row] = await database.query<{pushes: string | null; accepted: string | null; errors: string | null}[]>(
        `SELECT SUM(pushes) AS pushes, SUM(accepted) AS accepted, SUM(errors) AS errors
         FROM push_activity_minute WHERE minute_start > ${now} - ? AND minute_start <= ${now}`, [3600 * hours]);
    return { pushes: Number(row?.pushes ?? 0), accepted: Number(row?.accepted ?? 0), errors: Number(row?.errors ?? 0) };
}

export interface ActivityLogEntry {
    id: string;
    time: string;
    channel: string;
    title: string;
    accepted: number;
    errors: number;
}

interface LogRow {
    entry_id: string;
    occurred_seconds: number;
    channel_name: string;
    title: string;
    accepted: number;
    errors: number;
}

export async function notificationPage(database: Database, hours: number, beforeId?: string): Promise<{ rows: ActivityLogEntry[]; next: string | null }> {
    checkWindow(hours);
    if (beforeId !== undefined && (!/^[1-9]\d{0,19}$/.test(beforeId) || BigInt(beforeId) > 18446744073709551615n)) {
        throw new HttpError(400, 'Invalid log cursor');
    }
    const records = await database.query<LogRow[]>(
        `SELECT CAST(id AS CHAR) AS entry_id, UNIX_TIMESTAMP(occurred_at) AS occurred_seconds, channel_name, title, accepted, errors
         FROM push_activity_log WHERE occurred_at >= NOW() - INTERVAL ? HOUR` +
        (beforeId === undefined ? '' : ' AND id < CAST(? AS UNSIGNED)') + ' ORDER BY id DESC LIMIT 51',
        beforeId === undefined ? [hours] : [hours, beforeId]);
    const rows = records.slice(0, 50).map(row => ({
        id: row.entry_id, time: new Date(row.occurred_seconds * 1000).toISOString(),
        channel: row.channel_name, title: row.title, accepted: row.accepted, errors: row.errors
    }));
    return { rows, next: records.length > 50 ? rows.at(-1)?.id ?? null : null };
}

const incrementCounts = ' ON DUPLICATE KEY UPDATE pushes = pushes + 1, accepted = accepted + VALUES(accepted), errors = errors + VALUES(errors)';

/** Features are independent: failure to record one kind of activity must not suppress the rest. */
export async function recordActivity(database: Database, options: ActivityOptions | undefined, channel: string,
    title: string, accepted: number, errors: number): Promise<void> {
    async function write(kind: string, sql: string, values: readonly unknown[]): Promise<void> {
        try {
            await database.query<WriteResult>(sql, values);
        }
        catch {
            // Driver exceptions may contain expanded SQL including the notification title.
            console.error('Unable to record push activity: ' + kind);
        }
    }

    const writes: Promise<void>[] = [];
    if (options?.management) {
        writes.push(write('minute counts',
            'INSERT INTO push_activity_minute (minute_start, channel_name, pushes, accepted, errors) VALUES (FLOOR(UNIX_TIMESTAMP() / 60) * 60, ?, 1, ?, ?)' + incrementCounts,
            [channel, accepted, errors]));
    }
    if (options?.logging) {
        writes.push(write('notification log',
            'INSERT INTO push_activity_log (channel_name, title, accepted, errors) VALUES (?, ?, ?, ?)',
            [channel, title, accepted, errors]));
    }
    if (options?.metricsToken) {
        writes.push(write('cumulative counters',
            'INSERT INTO push_activity_counter (channel_name, pushes, accepted, errors) VALUES (?, 1, ?, ?)' + incrementCounts,
            [channel, accepted, errors]));
    }
    await Promise.all(writes);
}

export async function purgeActivity(database: Database): Promise<number> {
    let rows = 0;
    for (const sql of [
        'DELETE FROM push_activity_minute WHERE minute_start <= FLOOR(UNIX_TIMESTAMP() / 60) * 60 - 604800',
        'DELETE FROM push_activity_log WHERE occurred_at < NOW() - INTERVAL 7 DAY'
    ]) {
        try {
            rows += (await database.query<WriteResult>(sql)).affectedRows;
        }
        catch (error) {
            // The migration is optional when no activity features have been enabled.
            if (!(error instanceof DatabaseError && error.errno === 1146)) throw error;
        }
    }
    return rows;
}
