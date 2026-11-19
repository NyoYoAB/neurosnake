# NeuroSnake: one image serving the game client and the authoritative game server.
#   docker build -t neurosnake .
#   docker run -p 8000:8000 -e NS_SECRET=... neurosnake

# ---- 1. build the web client ----
FROM node:22-alpine AS web
WORKDIR /src
COPY shared/ shared/
COPY frontend/package.json frontend/package-lock.json frontend/
RUN cd frontend && npm ci --no-audit --no-fund
COPY frontend/ frontend/
RUN cd frontend && npm run build

# ---- 2. runtime ----
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    NS_ENV=production \
    NS_STATIC_DIR=/app/static \
    NS_GAME_CONFIG=/app/shared/game-config.json
WORKDIR /app
COPY backend/requirements.txt .
RUN pip install -r requirements.txt
COPY backend/app/ app/
COPY shared/ shared/
COPY --from=web /src/frontend/dist/ static/
RUN useradd --system --uid 10001 --home /app neurosnake && chown -R neurosnake /app
USER neurosnake
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2).status == 200 else 1)"
# one worker: rooms live in process memory (scale out with more containers)
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*", "--ws-max-size", "4096"]
