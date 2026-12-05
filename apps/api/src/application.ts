import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ApplicationLogger } from './logging.js';

export async function createApplication(quiet = false) {
  const app = await NestFactory.create(AppModule, { bodyParser: false, bufferLogs: !quiet, logger: quiet ? false : undefined, abortOnError: false });
  if (!quiet) app.useLogger(app.get(ApplicationLogger));
  app.enableShutdownHooks();
  return app;
}
