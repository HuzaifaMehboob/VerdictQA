import { Injectable, Logger } from '@nestjs/common';
import type { QueuedRun } from './events';

/**
 * Where webhook handling hands off test runs. For now it only logs them;
 * week 6 stores them in a jobs table for a worker to pick up.
 */
@Injectable()
export class RunQueue {
  private readonly logger = new Logger(RunQueue.name);

  enqueue(run: QueuedRun): void {
    this.logger.log(
      `run queued for ${run.ticket} · ${run.repo}#${run.pr} · commit ${run.sha} · ${run.trigger}`,
    );
  }
}
