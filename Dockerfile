# syntax=docker/dockerfile:1

# ---- Stage 1: build the web UI ------------------------------------------- #
FROM node:20-alpine AS web

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
COPY backend/browsecam/__init__.py /build/backend/browsecam/__init__.py
RUN npx vite build

# ---- Stage 2: runtime ---------------------------------------------------- #
FROM python:3.12-slim AS runtime

LABEL org.opencontainers.image.title="BrowseCAM" \
      org.opencontainers.image.description="LAN-only browser surveillance camera hub" \
      org.opencontainers.image.licenses="MIT"

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    BROWSECAM_HOST=0.0.0.0 \
    BROWSECAM_PORT=8443

WORKDIR /app

COPY backend/pyproject.toml ./backend/pyproject.toml
COPY backend/browsecam ./backend/browsecam
COPY README.md ./README.md
COPY --from=web /build/backend/browsecam/static ./backend/browsecam/static

RUN pip install --no-cache-dir "./backend[tls,analysis]"

# Never run the hub as root: it only needs to bind a port and read its own files.
RUN useradd --create-home --uid 10001 browsecam \
 && chown -R browsecam:browsecam /app
USER browsecam

EXPOSE 8443

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8443/api/health', timeout=3).status == 200 else 1)"

ENTRYPOINT ["browsecam"]
