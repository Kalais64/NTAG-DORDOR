import { EventEmitter } from 'node:events';

/**
 * Pembangun relay. Fase 1: in-process (`node:events`) setelah commit `withTenant`. Saat API >1 instance diganti
 * implementasi LISTEN/NOTIFY tanpa mengubah pemanggil (ARCHITECTURE §9). Proses lain (CLI) terbit lewat poll.
 */
export interface RelayWaker {
  wake(): void;
  /** Kembalian = berhenti berlangganan. */
  onWake(cb: () => void): () => void;
}

export class InProcessRelayWaker implements RelayWaker {
  private readonly emitter = new EventEmitter();

  wake(): void {
    this.emitter.emit('wake');
  }

  onWake(cb: () => void): () => void {
    this.emitter.on('wake', cb);
    return () => this.emitter.off('wake', cb);
  }
}
