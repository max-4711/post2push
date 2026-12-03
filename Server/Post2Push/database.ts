import mysql = require('mysql');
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

    constructor(cause: mysql.MysqlError) {
        super('Database query failed', { cause });
        this.name = 'DatabaseError';
        this.errno = cause.errno;
        this.connectionFailed = cause.fatal;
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
        port: config.port
    });

    return {
        query<T>(sql: string, values: readonly unknown[] = []): Promise<T> {
            return new Promise<T>((resolve, reject) => {
                pool.query(sql, [...values], (error, results: T) => {
                    if (error) {
                        reject(new DatabaseError(error));
                    }
                    else {
                        resolve(results);
                    }
                });
            });
        }
    };
}
