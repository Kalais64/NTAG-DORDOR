import { Controller, Get } from '@nestjs/common';

/** Liveness untuk tunnel/compose: `GET /health` (di luar prefix `/api`), tanpa autentikasi dan tanpa DB. */
@Controller()
export class HealthController {
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
