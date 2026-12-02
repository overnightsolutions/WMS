#!/bin/sh
# Portable backup file you can keep off-site. Needs pg_dump installed. Use the database's EXTERNAL connection string.
set -e
: "${DATABASE_URL:?Set DATABASE_URL to the external connection string}"
out="wms-backup-$(date +%Y%m%d-%H%M).dump"
pg_dump --format=custom --no-owner "$DATABASE_URL" -f "$out"
echo "Saved $out   (restore: pg_restore --no-owner -d <target-database-url> $out)"
