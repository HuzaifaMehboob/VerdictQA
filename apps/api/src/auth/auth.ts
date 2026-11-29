import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { SessionStore } from '@qa/db';
import { type Session } from '@qa/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DashboardEnv } from '../env';

/** Injection tokens; both are `null` when dashboard login is not configured. */
export const DASHBOARD = Symbol('DASHBOARD');
export const SESSIONS = Symbol('SESSIONS');

export const SESSION_COOKIE = 'qa_session';
export const STATE_COOKIE = 'qa_oauth_state';

export type AuthedRequest = FastifyRequest & { session: Session };

export function cookieOptions(dashboard: DashboardEnv, maxAge: number) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: dashboard.webUrl.startsWith('https://'),
    maxAge,
  };
}

export function clearSessionCookie(reply: FastifyReply, dashboard: DashboardEnv): void {
  reply.clearCookie(SESSION_COOKIE, cookieOptions(dashboard, 0));
}

/**
 * Requires a valid dashboard session (QA-21). Put it on every dashboard
 * route; /health, /webhooks/github, /artifacts and the login routes stay public.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(SESSIONS) private readonly sessions: SessionStore | null) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest & { session?: Session }>();
    const session = this.sessions?.get(request.cookies?.[SESSION_COOKIE]);
    if (!session) throw new UnauthorizedException('Log in with GitHub first');
    request.session = session;
    return true;
  }
}
