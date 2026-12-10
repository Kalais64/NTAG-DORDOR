import { Module } from '@nestjs/common';

import { ShiftSettingsController } from './api/shift-settings.controller.js';
import { ShiftController } from './api/shift.controller.js';
import { OpenShift } from './application/open-shift.js';
import { ShiftOutletDefaultsHandler } from './application/outlet-defaults.handler.js';
import { ShiftSettingsService } from './application/shift-settings.js';

/**
 * Modul inti core-shift (E1: buka shift online + hari usaha CORE_SHIFT-001; setelan bawaan outlet CORE_POS-004;
 * setelan shift & kas CORE_SHIFT-002).
 */
@Module({
  controllers: [ShiftController, ShiftSettingsController],
  providers: [OpenShift, ShiftOutletDefaultsHandler, ShiftSettingsService],
})
export class CoreShiftModule {}
