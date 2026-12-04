import mysql = require('mysql2/promise');
import DbConfig = require('./config/db.config');

export interface WriteResult {
    affectedRows: number;
}

/**
 * Minimal database abstraction. Each query borrows a pooled connection and
 * returns it automatically, so request handlers never own connections.
 */
export interface Database {
    query<T>(sql: string, values?: readonly unknown[]): Promise<T>;
}

export class DatabaseError extends Error {
    /** MySQL error number, e.g. 1062 for duplicate keys; undefined for non-server errors. */
    public readonly errno: number | undefined;
    public readonly connectionFailed: boolean;

    constructor(cause: unknown) {
        super('Database query failed', { cause });
        this.name = 'DatabaseError';
        const details: { errno?: unknown; fatal?: unknown } = typeof cause === 'object' && cause !== null ? cause : {};
        this.errno = typeof details.errno === 'number' ? details.errno : undefined;
        this.connectionFailed = details.fatal === true;
    }

    get isDuplicateKey(): boolean {
        return this.errno === 1062 || this.errno === 1586;
    }
}

export function createMysqlDatabase(config: DbConfig): Database {
    const pool = mysql.createPool({
        charset: 'UTF8MB4_UNICODE_CI',
        connectionLimit: config.connectionLimit,
        host: config.host,
        database: config.database,
        user: config.user,
        password: config.password,
        waitForConnections: config.waitForConnections,
        port: config.port,
        // Return DECIMAL values (e.g. SUM results) as numbers, as the former mysql driver did.
        decimalNumbers: true
    });

    return {
        async query<T>(sql: string, values: readonly unknown[] = []): Promise<T> {
            try {
                const [results] = await pool.query(sql, [...values]);
                // Callers declare the row shape they selected; rows are validated where they are used.
                return results as T;
            }
            catch (error) {
                throw new DatabaseError(error);
            }
        }
    };
}
