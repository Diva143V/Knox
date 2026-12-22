# Multi-stage build for self-hosted knox-gateway
FROM rust:bookworm AS builder
WORKDIR /app
COPY . .
RUN cargo build --release -p knox-gateway

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -r -u 10001 -m -d /data knox
COPY --from=builder /app/target/release/knox-gateway /usr/local/bin/knox-gateway

ENV KNOX_GATEWAY_BIND=0.0.0.0:8787 \
    KNOX_SYNC_DIR=/data/sync \
    KNOX_PROFILES_DIR=/data/profiles \
    KNOX_ADMIN_DIR=/data/admin

VOLUME ["/data"]
USER knox
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD curl -fsS http://127.0.0.1:8787/healthz || exit 1
ENTRYPOINT ["knox-gateway"]
