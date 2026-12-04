import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';
import swaggerJsdoc from 'swagger-jsdoc';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Public API contract version, independent of the software release. Increment on breaking API changes. */
export const apiVersion = 'v1';
const swaggerUiFiles = ['swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-ui-standalone-preset.js', 'favicon-16x16.png', 'favicon-32x32.png'];

/** Collects the `@openapi` annotations of the route sources into one OpenAPI document. */
export function generateSpecification() {
    return swaggerJsdoc({
        failOnErrors: true,
        definition: {
            openapi: '3.1.0',
            info: {
                title: 'post2push API',
                version: apiVersion,
                description: [
                    'Lightweight Web Push broker: create channels, register browser clients, subscribe them to channels, and push notifications to all subscribers.',
                    '',
                    'Request bodies are JSON. Text parameters must be JSON strings; `null` is treated like an omitted parameter. Errors are returned as `{ "Error": "..." }`.'
                ].join('\n')
            },
            // The document is served from <base route>/public/api/, so this resolves to the base route of every deployment.
            servers: [{ url: '../..', description: 'This post2push instance' }],
            tags: [
                { name: 'Service', description: 'Availability and maintenance' },
                { name: 'Channels', description: 'Push channels and sending notifications' },
                { name: 'Clients', description: 'Push notification receivers (browsers)' },
                { name: 'Subscriptions', description: 'Links between clients and channels' }
            ]
        },
        apis: [join(projectDirectory, 'routes', '*.ts')]
    });
}

/** Rejects documents that violate the OpenAPI schema or contain unresolvable references. */
export async function validateSpecification(specification) {
    await SwaggerParser.validate(structuredClone(specification));
}

/** Writes the validated `openapi.json` and a Swagger UI viewer into `directory`. */
export async function writeApiDocumentation(directory) {
    const specification = generateSpecification();
    await validateSpecification(specification);
    const swaggerUi = dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'openapi.json'), JSON.stringify(specification, null, 2) + '\n');
    for (const file of swaggerUiFiles) {
        copyFileSync(join(swaggerUi, file), join(directory, file));
    }
    for (const file of ['index.html', 'swagger-initializer.js']) {
        copyFileSync(join(projectDirectory, 'scripts', 'api-viewer', file), join(directory, file));
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await writeApiDocumentation(process.argv[2] ?? join(projectDirectory, 'dist', 'public', 'api'));
}
