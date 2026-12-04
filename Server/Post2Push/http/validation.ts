import type { Request } from 'express';
import { HttpError } from './errors';

export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Accepts `application/json` with optional parameters such as `charset`. */
export function requireJsonContent(req: Request): void {
    const mediaType = req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
        throw new HttpError(406, 'Only type application/json supported');
    }
}

/** Returns the parsed JSON body, or an empty object if no JSON body was sent. */
export function bodyOf(req: Request): JsonObject {
    const body: unknown = req.body;
    if (body === undefined) {
        return {};
    }
    if (!isJsonObject(body)) {
        throw new HttpError(400, 'Request body must be a JSON object');
    }
    return body;
}

/** `null` and absent fields are both treated as "not provided". */
export function optionalString(body: JsonObject, field: string): string | undefined {
    const value = body[field];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== 'string') {
        throw new HttpError(400, field + ' must be a string');
    }
    return value;
}

export function requiredString(body: JsonObject, field: string, missingStatus: number, missingMessage: string): string {
    const value = optionalString(body, field);
    if (value === undefined) {
        throw new HttpError(missingStatus, missingMessage);
    }
    return value;
}

/** Treats empty strings like absent values, as the API historically did for optional message fields. */
export function nonEmpty(value: string | undefined): string | undefined {
    return value === '' ? undefined : value;
}

export function routeParameter(req: Request, name: string): string {
    const value = req.params[name];
    if (typeof value !== 'string') {
        throw new HttpError(400, 'Missing ' + name);
    }
    return value;
}
