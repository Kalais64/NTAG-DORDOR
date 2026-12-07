# Runbook — cek dead letter queue (DLQ) pg-boss

Handler event (PLATFORM-007) gagal 5× (atau galat permanen) → job pindah ke queue `<handler>.dlq` dan log `error`
berisi `eventId`, `handler`, alasan. Payload job hanya `{eventId, tenantId}` (tanpa data bisnis). Cek harian, dan setiap
ada alert/log `error` dari worker. Baca saja; jangan `UPDATE`/`DELETE` manual di schema `pgboss`.

```sh
cd /opt/seduhin/infra/home-server
docker compose --env-file .env exec postgres psql -d seduhin -c "
  select name, count(*), min(created_on), max(created_on) from pgboss.job
   where name like '%.dlq' and state < 'active' group by name order by name;"
docker compose --env-file .env exec postgres psql -d seduhin -c "
  select id, source_name, data->>'eventId' as event_id, source_retry_count,
         left(source_output->>'message', 200) as error, created_on
    from pgboss.job where name = '<handler>.dlq' and state < 'active' order by created_on desc limit 20;"
```

Tindak lanjut: cari `event_id` di log API → perbaiki akar masalah (deploy) → kirim ulang lewat `boss.redrive('<handler>.dlq')`
(pg-boss 12; CLI/UI di luar scope PLATFORM-007). Handler idempoten (`processed_event`), jadi kirim ulang aman.
Job DLQ terhapus setelah retensi queue (bawaan pg-boss 14 hari) — tangani sebelum itu.
