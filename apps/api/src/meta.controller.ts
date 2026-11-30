import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import type { QaConfig } from '@qa/shared';
import { SessionGuard } from './auth/auth';
import { QA_CONFIG } from './runs.controller';

/** Display settings the dashboard needs: what one credit is worth. */
@Controller('meta')
@UseGuards(SessionGuard)
export class MetaController {
  constructor(@Inject(QA_CONFIG) private readonly config: QaConfig) {}

  @Get()
  get() {
    return { creditValueUsd: this.config.credits.valueUsd };
  }
}
