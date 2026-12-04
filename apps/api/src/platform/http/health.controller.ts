import { Controller, Get } from '@nestjs/common';

import { Public } from '../auth/auth.decorators.js';

/** Liveness untuk tunnel/compose: `GET /health` (di luar prefix `/api`), tanpa autentikasi dan tanpa DB. */
@Controller()
export class HealthController {
  @Get('health')
  @Public()
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
