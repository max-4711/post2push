export function requiredEnvironment(name: string): string {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
        throw new Error('Missing required environment variable: ' + name);
    }
    return value;
}

export function optionalEnvironment(name: string, fallback: string): string {
    const value = process.env[name];
    return value === undefined || value.trim() === '' ? fallback : value;
}

/** Reads a TCP port, rejecting values that are not integers between 1 and 65535. */
export function portEnvironment(name: string, fallback: number): number {
    const value = optionalEnvironment(name, String(fallback));
    const port = Number(value);
    if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
        throw new Error('Invalid port in environment variable: ' + name);
    }
    return port;
}
