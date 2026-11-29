import 'reflect-metadata';
import fastifyCookie from '@fastify/cookie';
import { Module, type DynamicModule, type LoggerService, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { JobStore, openDb, SessionStore, type Db } from '@qa/db';
import { ArtifactsController } from './artifacts.controller';
import { AuthController } from './auth/auth.controller';
import { DASHBOARD, SessionGuard, SESSIONS } from './auth/auth';
import { API_ENV, type ApiEnv } from './env';
import { RunQueue } from './github/run-queue.service';
import { GitHubUserApi } from './github/user-api';
import { GithubWebhooksController } from './github/webhooks.controller';
import { HealthController } from './health.controller';
import { MaskingLogger } from './masking-logger';
import { DB, ReposController } from './repos.controller';

@Module({})
export class AppModule {
  static register(env: ApiEnv, db: Db, githubUser: GitHubUserApi): DynamicModule {
    const sessions = env.dashboard ? new SessionStore(db, env.dashboard.encryptionKey) : null;
    return {
      module: AppModule,
      controllers: [
        HealthController,
        GithubWebhooksController,
        ArtifactsController,
        AuthController,
        ReposController,
      ],
      providers: [
        { provide: API_ENV, useValue: env },
        { provide: DB, useValue: db },
        { provide: JobStore, useValue: new JobStore(db) },
        { provide: DASHBOARD, useValue: env.dashboard ?? null },
        { provide: SESSIONS, useValue: sessions },
        { provide: GitHubUserApi, useValue: githubUser },
        RunQueue,
        SessionGuard,
      ],
    };
  }
}

/**
 * Builds the API on Fastify. `rawBody` keeps the exact request bytes, which
 * the webhook signature check needs; the cookie plugin reads and sets the
 * dashboard's session cookie.
 */
export async function createApp(
  env: ApiEnv,
  options: {
    logger?: LoggerService | LogLevel[] | false;
    db?: Db;
    githubUser?: GitHubUserApi;
  } = {},
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(
      env,
      options.db ?? openDb(env.dbPath),
      options.githubUser ?? new GitHubUserApi(),
    ),
    new FastifyAdapter(),
    { rawBody: true, logger: options.logger ?? new MaskingLogger() },
  );
  await app.register(fastifyCookie);
  await app.init();
  return app;
}
