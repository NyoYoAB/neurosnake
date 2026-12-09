#!/usr/bin/env bash
# Daily PostgreSQL backup for the docker compose stack.
#   ./deploy/backup.sh                 # one backup now
#   KEEP_DAYS=30 ./deploy/backup.sh    # keep 30 days instead of 14
# cron (daily at 03:15):
#   15 3 * * * cd /path/to/neurosnake && ./deploy/backup.sh >> backups/backup.log 2>&1
# Restore (stops nothing; replaces the tables with the backup's content):
#   docker compose exec -T db pg_restore -U neurosnake -d neurosnake --clean --if-exists < backups/neurosnake-YYYYmmdd-HHMMSS.dump
set -euo pipefail

cd "$(dirname "$0")/.."
BACKUP_DIR=${BACKUP_DIR:-backups}
KEEP_DAYS=${KEEP_DAYS:-14}
umask 077
mkdir -p "$BACKUP_DIR"

stamp=$(date -u +%Y%m%d-%H%M%S)
final="$BACKUP_DIR/neurosnake-$stamp.dump"
tmp="$final.partial"
trap 'rm -f "$tmp"' EXIT

# custom format: compressed, and pg_restore can restore all or part of it
docker compose exec -T db pg_dump -U neurosnake -d neurosnake --format=custom > "$tmp"
# a dump that pg_restore cannot read is not a backup
docker compose exec -T db pg_restore --list < "$tmp" > /dev/null
mv "$tmp" "$final"

find "$BACKUP_DIR" -maxdepth 1 -name 'neurosnake-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: $final ($(du -h "$final" | cut -f1))"
