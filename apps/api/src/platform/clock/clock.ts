/** Sumber waktu yang bisa diganti di test (jam palsu). Kode domain tidak memanggil `new Date()` langsung. */
export interface Clock {
  now(): Date;
}

export const CLOCK = Symbol('CLOCK');

export const systemClock: Clock = { now: () => new Date() };
