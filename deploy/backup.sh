#!/usr/bin/env bash
# Safe snapshot of the database + photos. Run from the deploy folder. Keeps the last 14.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups; STAMP=$(date +%Y%m%d-%H%M)
C="docker compose -f docker-compose.prod.yml"
$C exec -T houserent node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.env.DB_FILE);d.exec(\"VACUUM INTO '/data/snapshot.db'\")" 2>/dev/null
$C exec -T houserent tar -C /data -cf - snapshot.db uploads | gzip > "backups/houserent-$STAMP.tar.gz"
$C exec -T houserent rm -f /data/snapshot.db
ls -1t backups/*.tar.gz | tail -n +15 | xargs -r rm --
echo "Backup written: backups/houserent-$STAMP.tar.gz"
