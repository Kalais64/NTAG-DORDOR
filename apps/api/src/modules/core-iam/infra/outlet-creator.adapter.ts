import type {
  OutletCreateInput,
  OutletCreateResult,
  OutletCreatorPort,
} from '../../../platform/provisioning/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { createOutlet } from '../application/create-outlet.js';

/** `OutletCreatorPort` untuk CLI `outlet:create` (CORE_IAM-004) → facade `CoreIam.createOutlet`. */
export class OutletCreatorAdapter implements OutletCreatorPort {
  create(tx: Tx, input: OutletCreateInput): Promise<OutletCreateResult> {
    return createOutlet(tx, input);
  }
}
