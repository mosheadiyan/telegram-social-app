# Deployment — Ubuntu 24.04 + MariaDB 10.11 + Redis + Nginx + systemd

No Docker required in production (Docker images are only used for local integration tests).

```bash
# 0. System packages
sudo apt update && sudo apt install -y nodejs npm nginx mariadb-server redis-server certbot python3-certbot-nginx
sudo systemctl enable --now mariadb redis-server

# 1. Database + user
sudo mariadb -e "CREATE DATABASE tgsocial CHARACTER SET utf8mb4; CREATE USER 'tg'@'localhost' IDENTIFIED BY 'CHANGE_ME'; GRANT ALL ON tgsocial.* TO 'tg'@'localhost'; FLUSH PRIVILEGES;"

# 2. App
sudo mkdir -p /var/www/telegram-social && sudo chown $USER /var/www/telegram-social
cd /var/www/telegram-social         # copy/clone the project here
cp .env.example .env                # APP_ENV=production, real secrets:
                                    # BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, JWT_SECRET (>=32 random),
                                    # DATABASE_URL=mysql://tg:CHANGE_ME@127.0.0.1:3306/tgsocial
                                    # REDIS_URL=redis://127.0.0.1:6379
                                    # MINI_APP_URL=https://your-domain.example
                                    # ADMIN_TELEGRAM_IDS=<your numeric Telegram ID>
npm install
npm run db:migrate                  # Drizzle migrations for the configured dialect (MariaDB here)
npm run build

# 3. systemd + log rotation
sudo cp deploy/telegram-social.service /etc/systemd/system/
sudo cp deploy/logrotate.conf /etc/logrotate.d/telegram-social
sudo systemctl daemon-reload && sudo systemctl enable --now telegram-social

# 4. Nginx + HTTPS (required for Telegram Mini Apps)
sudo cp deploy/nginx.conf /etc/nginx/sites-available/telegram-social
sudo ln -s /etc/nginx/sites-available/telegram-social /etc/nginx/sites-enabled/
# edit server_name/root in the file first
sudo certbot --nginx -d your-domain.example
sudo nginx -t && sudo systemctl reload nginx

# 5. Telegram webhook
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://your-domain.example/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>"

# 6. Health checks
curl https://your-domain.example/api/health    # liveness
curl https://your-domain.example/api/ready     # readiness: db + redis ping (503 if down)
```

## Backups (automated)
```bash
# daily at 03:15, keep 14 days (deploy/backup.sh reads DB_* env from /etc/environment or defaults)
echo "15 3 * * * DB_PASS=CHANGE_ME /var/www/telegram-social/deploy/backup.sh >> /var/log/telegram-social-backup.log 2>&1" | sudo crontab -
# restore: DB_PASS=CHANGE_ME deploy/restore.sh /var/backups/telegram-social/tgsocial-YYYYMMDD-HHMMSS.sql.gz
```
Tested round-trip: `mysqldump`→gzip→restore produced a database with all 25 tables and intact rows.

## Operations
- Logs: `journalctl -u telegram-social -f` (logrotate config included for app log files).
- Restart recovery: systemd `Restart=on-failure`; DB pool uses keep-alive + `waitForConnections`.
- Multi-instance: run several API processes with the same `DATABASE_URL`/`REDIS_URL` —
  Socket.IO state, presence and rate limits are Redis-backed (verified by the cross-instance test).
- Updates: `npm run db:generate` (after schema edits, both dialects) → `npm run db:migrate` → `npm run build` → `sudo systemctl restart telegram-social`.
