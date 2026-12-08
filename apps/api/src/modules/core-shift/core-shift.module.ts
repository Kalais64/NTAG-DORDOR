import { Module } from '@nestjs/common';

import { ShiftController } from './api/shift.controller.js';
import { OpenShift } from './application/open-shift.js';
import { ShiftOutletDefaultsHandler } from './application/outlet-defaults.handler.js';

/** Modul inti core-shift (E1: buka shift online + hari usaha CORE_SHIFT-001; setelan bawaan outlet CORE_POS-004). */
@Module({
  controllers: [ShiftController],
  providers: [OpenShift, ShiftOutletDefaultsHandler],
})
export class CoreShiftModule {}
