import type { FastifyInstance } from 'fastify';

/**
 * Header keamanan untuk SEMUA respons API (QA-E1-01; OWASP REST Security Cheat Sheet "Security Headers"):
 * data, galat filter, 404 Fastify, dan preflight CORS. Tanpa dependensi (hook `onSend`), dipasang sebelum `ready()`.
 *
 * - `Cache-Control: no-store` = bawaan; rute yang memang boleh di-cache cukup memasang `Cache-Control` sendiri
 *   (tidak ditimpa). Respons token (`/auth/pin`) dan data tenant tidak pernah disimpan cache browser/proxy.
 * - `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
 * - API hanya JSON → `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` + `X-Frame-Options: DENY`
 *   (tidak boleh di-frame / menjalankan apa pun bila dibuka langsung di browser).
 * - `X-Powered-By` dibuang bila ada. HSTS dipasang di edge TLS (Cloudflare Tunnel), bukan di sini.
 */
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
} as const;
export const DEFAULT_CACHE_CONTROL = 'no-store';

export function registerSecurityHeaders(fastify: FastifyInstance): void {
  fastify.addHook('onSend', (_request, reply, payload, done) => {
    void reply.headers(SECURITY_HEADERS);
    if (!reply.hasHeader('cache-control'))
      void reply.header('cache-control', DEFAULT_CACHE_CONTROL);
    void reply.removeHeader('x-powered-by');
    done(null, payload);
  });
}
