import { PosCatalogResponseSchema } from '@seduhin/contracts';
import { useQuery } from '@tanstack/react-query';

import { api, bearerAuth } from '../../lib/api';
import { cartStore } from './cart-store';

export const CATALOG_KEY = ['catalog'] as const;

/** Katalog + setelan pajak outlet dari token (CORE_CATALOG-001). */
export const useCatalog = () =>
  useQuery({
    queryKey: CATALOG_KEY,
    queryFn: () => api('/pos/catalog', { auth: bearerAuth(), schema: PosCatalogResponseSchema }),
    staleTime: 5 * 60_000,
  });

/** Keranjang tersimpan dimuat sekali saat layar kasir pertama dibuka. */
export const useCartLoaded = () =>
  useQuery({ queryKey: ['cart-loaded'], queryFn: cartStore.load, staleTime: Infinity });
