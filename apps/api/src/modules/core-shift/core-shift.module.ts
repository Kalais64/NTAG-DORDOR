import { Module } from '@nestjs/common';

import { ShiftController } from './api/shift.controller.js';
import { OpenShift } from './application/open-shift.js';

/** Modul inti core-shift (E1: buka shift online + hari usaha, CORE_SHIFT-001). */
@Module({
  controllers: [ShiftController],
  providers: [OpenShift],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- kelas @Module Nest memang kosong (lihat Usulan allowWithDecorator)
export class CoreShiftModule {}
