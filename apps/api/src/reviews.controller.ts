import { Controller, Get, Inject, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ReviewStore } from '@qa/db';
import type { FastifyReply } from 'fastify';
import { SessionGuard, type AuthedRequest } from './auth/auth';
import { RepoAccess } from './auth/repo-access';

/**
 * Code reviews for the dashboard (week 15): newest first, with their
 * findings, only for repos the user can reach through the App.
 */
@Controller('reviews')
@UseGuards(SessionGuard)
export class ReviewsController {
  constructor(
    @Inject(ReviewStore) private readonly reviews: ReviewStore,
    @Inject(RepoAccess) private readonly access: RepoAccess,
  ) {}

  @Get()
  async list(
    @Req() request: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query('repo') repo?: string,
    @Query('page') page?: string,
  ) {
    const repos = (await this.access.list(request, reply)).map((r) => r.fullName);
    return this.reviews.list({ repos, ...(repo && { repo }), page: Number(page) || 1 });
  }
}
