import { cpSync } from 'node:fs';

cpSync('public', 'dist/public', { recursive: true });
cpSync('management/index.html', 'dist/management/index.html');
cpSync('../../LICENSE', 'dist/LICENSE');
