import { ConsoleLogger } from '@nestjs/common';
import { secretMasker } from '@qa/shared';

/** Nest's console logger with tokens, keys and email addresses masked (QA-20). */
export class MaskingLogger extends ConsoleLogger {
  private readonly mask = secretMasker(process.env);

  private clean(message: unknown): unknown {
    return typeof message === 'string' ? this.mask(message) : message;
  }

  override log(message: unknown, ...rest: unknown[]): void {
    super.log(this.clean(message), ...rest);
  }
  override warn(message: unknown, ...rest: unknown[]): void {
    super.warn(this.clean(message), ...rest);
  }
  override error(message: unknown, ...rest: unknown[]): void {
    super.error(this.clean(message), ...rest);
  }
  override debug(message: unknown, ...rest: unknown[]): void {
    super.debug(this.clean(message), ...rest);
  }
  override verbose(message: unknown, ...rest: unknown[]): void {
    super.verbose(this.clean(message), ...rest);
  }
}
