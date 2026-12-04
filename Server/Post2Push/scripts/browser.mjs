import { cpSync } from 'node:fs';

cpSync('public', 'dist/public', { recursive: true });
