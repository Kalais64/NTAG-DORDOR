# syntax=docker/dockerfile:1
# PostgreSQL 16 + WAL-G untuk server founder / VPS. Image dasar sama dengan docker-compose.yml lokal.
# Mengganti WALG_VERSION wajib memperbarui kedua SHA256 di bawah (dari *.tar.gz.sha256 rilis resmi).
FROM postgres:16.16-trixie

ARG WALG_VERSION=3.0.10
ARG TARGETARCH

RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) asset=wal-g-pg-24.04-amd64;   sha=03ead332e08282be8e57dc10762fd2c418ba6a38262f6e3d096252ef45339fd5 ;; \
      arm64) asset=wal-g-pg-24.04-aarch64; sha=b472c96cf4b34377bf45a7c2cc3bc7a60e8eef369c7e956786143bebd378ed0c ;; \
      *) echo "arsitektur tidak didukung: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    curl -fsSLo /tmp/walg.tar.gz "https://github.com/wal-g/wal-g/releases/download/v${WALG_VERSION}/${asset}.tar.gz"; \
    echo "${sha}  /tmp/walg.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/walg.tar.gz -C /tmp; \
    install -m 0755 "/tmp/${asset}" /usr/local/bin/wal-g; \
    rm -f /tmp/walg.tar.gz "/tmp/${asset}"; \
    apt-get purge -y --auto-remove curl; \
    rm -rf /var/lib/apt/lists/*; \
    wal-g --version

COPY --chmod=0755 archive-wal.sh /usr/local/bin/archive-wal.sh
