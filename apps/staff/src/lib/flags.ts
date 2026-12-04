/**
 * `/pos/dev-device` (tempel token cetakan seed, AC5 CORE_IAM-001) hanya ada di dev atau bila `VITE_DEV_DEVICE=1`
 * (mis. build uji di tablet). Produksi memakai pairing perangkat (di luar E1).
 */
export const DEV_DEVICE_ENABLED = import.meta.env.DEV || import.meta.env.VITE_DEV_DEVICE === '1';
