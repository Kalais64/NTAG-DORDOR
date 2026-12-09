# AGENTS.md — untuk agen non-Claude Code (Antigravity/Gemini, Codex, dll.)

**Sumber aturan tunggal: [`CLAUDE.md`](CLAUDE.md).** Baca seluruhnya sebelum bekerja, termasuk bagian
"Cara kerja operasional". Berkas ini hanya menambah hal yang di Claude Code ditegakkan mesin tetapi tidak berlaku
otomatis untukmu. Jangan menyalin aturan ke sini — bila bertentangan, `CLAUDE.md` yang berlaku.

## Peran

- Tugasmu selalu menyebut satu peran. Baca definisinya di `.claude/agents/<peran>.md` dan bekerja persis sebagai peran itu
  (area file, larangan, format laporan). Jangan mengerjakan area peran lain; tulis sebagai **Permintaan** di laporan.
- Kamu tidak punya subagen `supervisor`. Hasilmu selalu **PR draft** ke `chore/ai-team-planning`; review, `gh pr ready`, dan
  merge hanya oleh orchestrator setelah supervisor Claude APPROVED.

## Pagar yang harus kamu tegakkan sendiri (hook Claude Code tidak berjalan untukmu)

- **File pagar** (`*.test.ts(x)`, `*.spec.ts(x)` yang sudah di-commit, `.github/`, `vitest.config.*`, `playwright.config.*`,
  `eslint.config.*`, `.dependency-cruiser.*`, `turbo.json`, `.prettierignore`, `.gitleaks.toml`): hanya boleh diperketat/ditambah.
  Sebut setiap file pagar yang kamu sentuh + alasannya di laporan. Dilarang `.skip/.only`, menghapus assertion, `gitleaks:allow`.
- **Gerbang kualitas sebelum push** (pengganti hook `quality-gate`): `pnpm format:check`, `pnpm depcruise`,
  `pnpm turbo run lint typecheck test --filter='...[HEAD]'`, plus test integrasi yang relevan. Semua harus hijau; tempel angkanya di laporan.
- Bila `pnpm` tidak ada di PATH: `node ~/.npm/_npx/feca9d802792c699/node_modules/pnpm/bin/pnpm.mjs` (versi 12.25.1, sesuai `packageManager`).

## Lingkungan mesin ini

- **Postgres port 5432 milik pemilik — jangan disentuh. 5433 = cluster Seduhin bersama — jangan dipakai untuk test.**
  Test integrasi memakai cluster sendiri di port yang disebut tugasmu (≥5434); matikan setelah selesai.
- Kerja di **git worktree baru milikmu** (mis. di `$TMPDIR`) dari `origin/chore/ai-team-planning` terbaru. Jangan checkout,
  menulis, atau `git stash pop` di checkout utama maupun worktree agen lain (`.claude/worktrees/*`).
- Jangan ubah `CLAUDE.md`, `AGENTS.md`, `.claude/`, dan konfigurasi akun/izin apa pun.
- Jangan pernah push ke `main`, `push --force` ke branch orang lain, atau merge PR.
- Tidak ada aksi berbayar, pembuatan akun, perubahan DNS/infra luar tanpa persetujuan pemilik.

## Commit & laporan

- Conventional Commits + ID story, diakhiri trailer `Co-Authored-By` sesuai model yang kamu jalankan
  (mis. `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` bila model Claude).
- Laporan akhir sesuai batas baris di tugas: PR + head, angka test dari perintah yang benar-benar dijalankan, file pagar yang
  disentuh, **Usulan**, **Permintaan**. Tidak ada klaim tanpa output perintah.
