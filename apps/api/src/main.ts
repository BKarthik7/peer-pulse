import { AppConfiguration } from './configuration.js';
import { createApplication } from './application.js';

const app = await createApplication();
await app.listen(app.get(AppConfiguration).port, '0.0.0.0');
