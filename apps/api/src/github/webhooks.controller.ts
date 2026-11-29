import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { Webhooks } from '@octokit/webhooks';
import { ReviewStore } from '@qa/db';
import type { FastifyRequest } from 'fastify';
import { API_ENV, type ApiEnv } from '../env';
import { decideEvent, type EventDecision } from './events';
import { RunQueue } from './run-queue.service';

/**
 * POST /webhooks/github: checks the signature GitHub puts in
 * X-Hub-Signature-256 against the raw body, rejects anything that fails,
 * queues a test run for a PR labelled ready-for-qa, and a code review for a
 * PR labelled verdictqa-review or commented "@verdictqa review".
 */
@Controller('webhooks')
export class GithubWebhooksController {
  private readonly logger = new Logger(GithubWebhooksController.name);
  private readonly webhooks: Webhooks;

  constructor(
    @Inject(API_ENV) env: ApiEnv,
    @Inject(RunQueue) private readonly queue: RunQueue,
    @Inject(ReviewStore) private readonly reviews: ReviewStore,
  ) {
    this.webhooks = new Webhooks({ secret: env.webhookSecret });
  }

  @Post('github')
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers('x-github-event') event: string | undefined,
    @Headers('x-hub-signature-256') signature: string | undefined,
  ): Promise<{ result: EventDecision['kind'] | 'pong'; detail?: string }> {
    const body = request.rawBody?.toString('utf8') ?? '';
    if (!signature || !(await this.isSigned(body, signature))) {
      this.logger.warn(
        `Rejected a ${event ?? 'webhook'} event with a missing or invalid signature`,
      );
      throw new UnauthorizedException('Invalid webhook signature');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new BadRequestException(
        'The webhook body is not JSON (set the content type to application/json)',
      );
    }

    const decision = decideEvent(event ?? '', payload);
    switch (decision.kind) {
      case 'queue': {
        const job = this.queue.enqueue(decision.run);
        const ticket = decision.run.ticket ?? 'no ticket';
        return {
          result: 'queue',
          detail: `job ${job.id}: ${ticket} for ${decision.run.repo}#${decision.run.pr}`,
        };
      }
      case 'review': {
        const { repo, pr, trigger } = decision.review;
        const review = this.reviews.add(decision.review);
        this.logger.log(`review queued for ${repo}#${pr} · ${trigger} · review ${review.id}`);
        return { result: 'review', detail: `review ${review.id} for ${repo}#${pr}` };
      }
      case 'ignore':
        this.logger.debug(`Ignored: ${decision.reason}`);
        return decision.reason === 'ping'
          ? { result: 'pong' }
          : { result: 'ignore', detail: decision.reason };
    }
  }

  private async isSigned(body: string, signature: string): Promise<boolean> {
    try {
      return await this.webhooks.verify(body, signature);
    } catch {
      return false;
    }
  }
}
