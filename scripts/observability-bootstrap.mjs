import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bootstrapFromEnvironment } from '../deploy/observability/bootstrap.mjs';
export { ObservabilityBootstrap } from '../deploy/observability/bootstrap.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await bootstrapFromEnvironment();
