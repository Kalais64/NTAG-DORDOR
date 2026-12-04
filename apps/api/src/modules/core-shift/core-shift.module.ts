import { Module } from '@nestjs/common';

import { ShiftController } from './api/shift.controller.js';
import { OpenShift } from './application/open-shift.js';

/** Modul inti core-shift (E1: buka shift online + hari usaha, CORE_SHIFT-001). */
@Module({
  controllers: [ShiftController],
  providers: [OpenShift],
})
export class CoreShiftModule {}
