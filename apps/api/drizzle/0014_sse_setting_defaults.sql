-- PLATFORM-008 · Default Katalog setelan ERD §5: batas stream SSE (pola 0005/0008; nilai di luar rentang dibaca
-- sebagai default oleh PlatformSettings). Dijalankan sebagai `migrator`.
INSERT INTO platform.platform_setting (key, value, updated_by) VALUES
  ('sse.max_streams_per_outlet', '20', 'migration'),
  ('sse.max_streams_per_process', '500', 'migration')
  ON CONFLICT (key) DO NOTHING;
