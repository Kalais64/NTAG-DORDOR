import { Module } from '@nestjs/common';

import { DEVICE_STATUS_PORT } from '../../platform/auth/index.js';
import { DeviceStatusAdapter } from './infra/device-status.adapter.js';

/** Modul inti core-device. E1: hanya penyedia `DeviceStatusPort` untuk AuthGuard (CORE_IAM-001). */
@Module({
  providers: [
    DeviceStatusAdapter,
    { provide: DEVICE_STATUS_PORT, useExisting: DeviceStatusAdapter },
  ],
  exports: [DEVICE_STATUS_PORT],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- kelas @Module Nest memang kosong (lihat Usulan allowWithDecorator)
export class CoreDeviceModule {}
