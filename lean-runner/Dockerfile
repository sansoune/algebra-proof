FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV ELAN_HOME=/opt/elan
ENV PATH="/opt/elan/bin:${PATH}"

RUN curl https://elan.lean-lang.org/elan-init.sh -sSf \
  | sh -s -- -y --default-toolchain leanprover/lean4:stable \
  && chmod -R a+rX /opt/elan

WORKDIR /app
COPY server.mjs /app/server.mjs

RUN useradd -m -u 10001 leanuser && chown -R leanuser:leanuser /app /opt/elan
USER leanuser

RUN lean --version

ENV PORT=10000
EXPOSE 10000

CMD ["node", "/app/server.mjs"]