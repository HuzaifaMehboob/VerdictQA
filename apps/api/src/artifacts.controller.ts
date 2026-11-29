import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  StreamableFile,
} from '@nestjs/common';
import { API_ENV, type ApiEnv } from './env';

/**
 * GET /artifacts/:runId/<file> serves a run's screenshots (QA-18), so the
 * links in PR comments open. Only images are served: traces record request
 * headers, which can include secrets such as the Vercel protection bypass.
 * The file must be inside that run's own folder, so `../` and other runs are
 * refused.
 */

const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** The absolute path of `file` in the run's folder, or undefined if it is not a servable image there. */
export function resolveArtifact(
  artifactsDir: string,
  runId: string,
  file: string,
): string | undefined {
  if (!RUN_ID.test(runId) || !file || file.includes('\0')) return undefined;
  if (!IMAGE_TYPES[path.extname(file).toLowerCase()]) return undefined;
  const runDir = path.resolve(artifactsDir, runId);
  const target = path.resolve(runDir, file);
  return target.startsWith(runDir + path.sep) ? target : undefined;
}

@Controller('artifacts')
export class ArtifactsController {
  constructor(@Inject(API_ENV) private readonly env: ApiEnv) {}

  @Get(':runId/*')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  serve(@Param('runId') runId: string, @Param('*') file: string): StreamableFile {
    const target = resolveArtifact(this.env.artifactsDir, runId, file);
    if (!target || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
      throw new NotFoundException('No such screenshot');
    }
    return new StreamableFile(createReadStream(target), {
      type: IMAGE_TYPES[path.extname(target).toLowerCase()],
    });
  }
}
