import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { RepoSettingsStore, type Db } from '@qa/db';
import {
  repoSettingsFrom,
  repoSettingsSchema,
  settingsErrors,
  type QaConfig,
  type RepoSettings,
} from '@qa/shared';
import type { FastifyReply } from 'fastify';
import { SessionGuard, type AuthedRequest } from './auth/auth';
import { DB, RepoAccess } from './auth/repo-access';
import { QA_CONFIG } from './runs.controller';

export interface SettingsResponse {
  settings: RepoSettings;
  /** 'repo' when saved for this repo, 'config' when they are qa.config.yaml's defaults. */
  source: 'repo' | 'config';
  updatedAt?: string;
  updatedBy?: string;
}

/**
 * Settings per repo (QA-25): models per step, the usage cap, the staging and
 * production URLs and the smoke pages. Validated with the same schema as the
 * dashboard form. Testing production can only be allowed in qa.config.yaml.
 */
@Controller('repos/:owner/:name/settings')
@UseGuards(SessionGuard)
export class SettingsController {
  private readonly store: RepoSettingsStore;

  constructor(
    @Inject(DB) db: Db,
    @Inject(RepoAccess) private readonly access: RepoAccess,
    @Inject(QA_CONFIG) private readonly config: QaConfig,
  ) {
    this.store = new RepoSettingsStore(db);
  }

  @Get()
  async read(
    @Param('owner') owner: string,
    @Param('name') name: string,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SettingsResponse> {
    const repo = await this.access.require(request, reply, `${owner}/${name}`);
    const saved = this.store.get(repo.fullName);
    const parsed = saved && repoSettingsSchema.safeParse(saved.settings);
    if (saved && parsed?.success) {
      return {
        settings: parsed.data,
        source: 'repo',
        updatedAt: saved.updatedAt,
        ...(saved.updatedBy && { updatedBy: saved.updatedBy }),
      };
    }
    return { settings: repoSettingsFrom(this.config), source: 'config' };
  }

  @Put()
  async save(
    @Param('owner') owner: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SettingsResponse> {
    const repo = await this.access.require(request, reply, `${owner}/${name}`);
    const parsed = repoSettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Some settings are not valid',
        errors: settingsErrors(parsed.error),
      });
    }
    this.store.set(repo.fullName, repo.installationId, parsed.data, request.session.login);
    return this.read(owner, name, request, reply);
  }

  /** Back to qa.config.yaml's defaults for this repo. */
  @Delete()
  @HttpCode(204)
  async reset(
    @Param('owner') owner: string,
    @Param('name') name: string,
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const repo = await this.access.require(request, reply, `${owner}/${name}`);
    this.store.delete(repo.fullName);
  }
}
