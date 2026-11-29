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
import { decideEvent, decideReview } from './events';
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
  ): Promise<{ result: 'queue' | 'review' | 'ignore' | 'pong'; detail?: string }> {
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

    // One event can queue both: a push to a PR labelled ready-for-qa and verdictqa-review.
    const qa = decideEvent(event ?? '', payload);
    const review = decideReview(event ?? '', payload);
    const details: string[] = [];
    if (qa.kind === 'queue') {
      const job = this.queue.enqueue(qa.run);
      details.push(
        `job ${job.id}: ${qa.run.ticket ?? 'no ticket'} for ${qa.run.repo}#${qa.run.pr}`,
      );
    }
    if (review.kind === 'review') {
      const { repo, pr, trigger } = review.review;
      const queued = this.reviews.add(review.review);
      this.logger.log(`review queued for ${repo}#${pr} · ${trigger} · review ${queued.id}`);
      details.push(`review ${queued.id} for ${repo}#${pr}`);
    }
    if (qa.kind === 'queue') return { result: 'queue', detail: details.join('; ') };
    if (details.length > 0) return { result: 'review', detail: details.join('; ') };
    this.logger.debug(`Ignored: ${qa.reason}`);
    return qa.reason === 'ping' ? { result: 'pong' } : { result: 'ignore', detail: qa.reason };
  }

  private async isSigned(body: string, signature: string): Promise<boolean> {
    try {
      return await this.webhooks.verify(body, signature);
    } catch {
      return false;
    }
  }
}
