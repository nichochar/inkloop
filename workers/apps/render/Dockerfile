# inkloop-render: the existing Python package (host/) behind `inkloop serve`.
# Build context is the REPO ROOT (wrangler: image_build_context = "../../..").
#   docker build -f workers/apps/render/Dockerfile -t inkloop-render .
# Cloudflare Containers run linux/amd64 images.
#
# NO SECRETS in this image: no Dropbox credentials, no config files, no
# fixtures. The root .dockerignore is an allow-list (host/ sources only).
# UNVERIFIED: Docker is not available on the build box; this file has not been built yet.

FROM ghcr.io/astral-sh/uv:0.13.9 AS uv

FROM python:3.12-slim-bookworm

ARG PANDOC_VERSION=3.1.11.1
ARG PANDOC_SHA256=ab0ac0aa1c3f9b23243d14e43023e06cbce51a52420aba17d27bd0d9c28f73ac
ARG TYPST_VERSION=0.15.1
ARG TYPST_SHA256=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c
# Literata is SIL OFL 1.1 (redistributable), fetched at build time from
# google/fonts at a pinned commit; it is not committed to this repo.
ARG LITERATA_COMMIT=4e5f06dbb274a27ebe71ed54ea706b3ee40eabd9
ARG LITERATA_SHA256=b41138c9373112f32abb589cc22e8674b06ed4048b0c513be922bdd26f274440

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    INKLOOP_HOME=/tmp/inkloop-home

# Fonts: DejaVu (serif/sans/mono fallbacks in plan.typ) + Literata (body).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils fontconfig fonts-dejavu-core fonts-dejavu-extra \
 && curl -fsSL -o /tmp/pandoc.deb "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-1-amd64.deb" \
 && echo "${PANDOC_SHA256}  /tmp/pandoc.deb" | sha256sum -c - \
 && dpkg -i /tmp/pandoc.deb \
 && curl -fsSL -o /tmp/typst.tar.xz "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-x86_64-unknown-linux-musl.tar.xz" \
 && echo "${TYPST_SHA256}  /tmp/typst.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/typst.tar.xz -C /tmp \
 && install -m 0755 /tmp/typst-x86_64-unknown-linux-musl/typst /usr/local/bin/typst \
 && mkdir -p /usr/share/fonts/truetype/literata \
 && curl -fsSL -o "/usr/share/fonts/truetype/literata/Literata[opsz,wght].ttf" \
      "https://raw.githubusercontent.com/google/fonts/${LITERATA_COMMIT}/ofl/literata/Literata%5Bopsz,wght%5D.ttf" \
 && echo "${LITERATA_SHA256}  /usr/share/fonts/truetype/literata/Literata[opsz,wght].ttf" | sha256sum -c - \
 && curl -fsSL -o /usr/share/fonts/truetype/literata/OFL.txt \
      "https://raw.githubusercontent.com/google/fonts/${LITERATA_COMMIT}/ofl/literata/OFL.txt" \
 && fc-cache -f \
 && apt-get purge -y curl xz-utils && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* /tmp/*

COPY --from=uv /uv /usr/local/bin/uv

WORKDIR /app
# Dependencies first (layer cache), then the package itself.
COPY host/pyproject.toml host/uv.lock host/README.md ./
RUN uv sync --frozen --no-dev --no-install-project --python /usr/local/bin/python3.12
COPY host/inkloop ./inkloop
COPY host/templates ./templates
RUN uv sync --frozen --no-dev --python /usr/local/bin/python3.12 \
 && /app/.venv/bin/inkloop --version && typst --version && pandoc --version | head -1

RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin inkloop \
 && mkdir -p /tmp/inkloop-home && chown inkloop /tmp/inkloop-home
USER inkloop

EXPOSE 8080
ENV PATH="/app/.venv/bin:${PATH}"
CMD ["inkloop", "serve", "--host", "0.0.0.0", "--port", "8080"]
