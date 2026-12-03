import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { DatabaseError } from '../database';

/** An error whose message is safe to return to API callers. */
export class HttpError extends Error {
    constructor(public readonly status: number, message: string) {
        super(message);
        this.name = 'HttpError';
    }
}

type AsyncRequestHandler = (req: Request, res: Response) => Promise<void>;

/** Forwards rejected handler promises to Express's error handling (Express 4 does not do this). */
export function asyncHandler(handler: AsyncRequestHandler): RequestHandler {
    return (req, res, next) => {
        handler(req, res).catch(next);
    };
}

/** Builds a handler that rejects a method/route combination with a fixed status. */
export function reject(status: number, message: string): RequestHandler {
    return (_req, res) => {
        res.status(status).json({ Error: message });
    };
}

export function notFound(req: Request, _res: Response, next: NextFunction): void {
    next(new HttpError(404, 'Route ' + req.originalUrl + ' does not exist.'));
}

function clientErrorStatus(error: unknown): number | undefined {
    if (typeof error !== 'object' || error === null) {
        return undefined;
    }
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) {
        next(error);
        return;
    }
    if (error instanceof HttpError) {
        res.status(error.status).json({ Error: error.message });
        return;
    }
    if (error instanceof DatabaseError) {
        // Driver errors can include the expanded query (including credentials and titles).
        console.error('Database error:', { errno: error.errno, connectionFailed: error.connectionFailed });
        const message = error.connectionFailed
            ? 'Unable to establish a connection to the database!'
            : 'Unknown database error';
        res.status(500).json({ Error: message });
        return;
    }
    // Errors raised by Express/body parsing (e.g. malformed JSON) carry a client status.
    const status = clientErrorStatus(error);
    if (status !== undefined && error instanceof Error) {
        res.status(status).json({ Error: error.message });
        return;
    }
    console.error('Unhandled error:', error);
    res.status(500).json({ Error: 'Internal server error' });
};
