import 'reflect-metadata';
import { Module, type DynamicModule, type LoggerService, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { API_ENV, type ApiEnv } from './env';
import { GithubWebhooksController } from './github/webhooks.controller';
import { RunQueue } from './github/run-queue.service';
import { ArtifactsController } from './artifacts.controller';
import { HealthController } from './health.controller';
import { MaskingLogger } from './masking-logger';
import { JobStore, openDb } from '@qa/db';

@Module({})
export class AppModule {
  static register(env: ApiEnv, store: JobStore): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, GithubWebhooksController, ArtifactsController],
      providers: [
        { provide: API_ENV, useValue: env },
        { provide: JobStore, useValue: store },
        RunQueue,
      ],
    };
  }
}

/**
 * Builds the API on Fastify. `rawBody` keeps the exact request bytes, which
 * the webhook signature check needs.
 */
export async function createApp(
  env: ApiEnv,
  options: { logger?: LoggerService | LogLevel[] | false; store?: JobStore } = {},
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(env, options.store ?? new JobStore(openDb(env.dbPath))),
    new FastifyAdapter(),
    { rawBody: true, logger: options.logger ?? new MaskingLogger() },
  );
  await app.init();
  return app;
}
