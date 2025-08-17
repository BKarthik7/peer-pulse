import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { AppConfiguration } from './configuration.js';
import { ApplicationLogger } from './logging.js';

const app = await NestFactory.create(AppModule, { bufferLogs: true });
app.useLogger(app.get(ApplicationLogger));
app.enableShutdownHooks();
await app.listen(app.get(AppConfiguration).port, '0.0.0.0');
