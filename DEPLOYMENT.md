# Deployment

Full step-by-step: [`deploy/README-deploy.md`](deploy/README-deploy.md) — Ubuntu 24.04,
MariaDB 10.11, Redis, Nginx (HTTPS via certbot), systemd, logrotate, daily `mysqldump` backups,
`/api/health` + `/api/ready` monitoring, webhook registration.

```bash
sudo apt install -y nodejs npm nginx mariadb-server redis-server certbot python3-certbot-nginx
sudo systemctl enable --now mariadb redis-server
# CREATE DATABASE tgsocial + user 'tg' (see deploy/README-deploy.md)
cp .env.example .env     # APP_ENV=production; DATABASE_URL=mysql://tg:…@127.0.0.1:3306/tgsocial
                         # REDIS_URL=redis://127.0.0.1:6379; BOT_TOKEN/…; MINI_APP_URL=https://…
npm install && npm run db:migrate && npm run build
sudo cp deploy/telegram-social.service /etc/systemd/system/
sudo cp deploy/logrotate.conf /etc/logrotate.d/telegram-social
sudo systemctl daemon-reload && sudo systemctl enable --now telegram-social
sudo cp deploy/nginx.conf /etc/nginx/sites-available/telegram-social   # edit server_name/root
sudo certbot --nginx -d your-domain.example
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://your-domain.example/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>"
curl https://your-domain.example/api/ready   # {ok:true, db:true, redis:true, dialect:"mysql"}
```

Updates: `npm run db:generate` (if schema changed) → `npm run db:migrate` → `npm run build` →
`sudo systemctl restart telegram-social`. Backups: cron `deploy/backup.sh` (see guide); restore with
`deploy/restore.sh`. Local integration rig (MariaDB+Redis in Docker): `bash apps/api/scripts/dev-services.sh up`.
