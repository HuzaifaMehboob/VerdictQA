import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobStore, type Job } from '../jobs/job-store';
import type { QueuedRun } from './events';

/**
 * Where webhook handling hands off test runs: each one becomes a row in the
 * jobs table for the worker to pick up. The webhook never runs tests itself.
 */
@Injectable()
export class RunQueue {
  private readonly logger = new Logger(RunQueue.name);

  constructor(@Inject(JobStore) private readonly store: JobStore) {}

  enqueue(run: QueuedRun): Job {
    const job = this.store.add(run);
    const where = `${run.repo}#${run.pr} · commit ${run.sha}`;
    if (run.ticket) {
      this.logger.log(`run queued for ${run.ticket} · ${where} · ${run.trigger} · job ${job.id}`);
    } else {
      this.logger.warn(
        `No Jira ticket found for ${where} (branch "${run.branch}", title "${run.title}"); ` +
          `job ${job.id} will comment on the PR`,
      );
    }
    return job;
  }
}
