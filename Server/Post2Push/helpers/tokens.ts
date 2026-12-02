import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

const tokenAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Cryptographically random alphanumeric token, e.g. for client/subscription tokens and push secrets. */
export function generateToken(length: number): string {
    let token = '';
    for (let i = 0; i < length; i++) {
        token += tokenAlphabet[randomInt(tokenAlphabet.length)];
    }
    return token;
}

/** Compares secrets without leaking the position of the first difference through timing. */
export function secretsEqual(provided: string, expected: string): boolean {
    const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
    return timingSafeEqual(digest(provided), digest(expected));
}
