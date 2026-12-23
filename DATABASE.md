# Database

Two Drizzle dialects, identical table/column/index names (25 tables):

- **Production:** MariaDB 10.11+ via `drizzle-orm/mysql-core` (`src/db/schema.mysql.ts`)
  + `mysql2` connection pool (`connectionLimit` from `DB_POOL_SIZE`, keep-alive, wait-for-connections).
  Migrations: `apps/api/drizzle-mysql/` (Drizzle Kit, `drizzle.config.mysql.ts`).
- **Development adapter:** SQLite via better-sqlite3 (`src/db/schema.ts`, migrations in `apps/api/drizzle/`).

Dialect is selected by `DATABASE_URL` scheme (`mysql://`/`mariadb://` → MySQL, otherwise SQLite) in `src/config.ts`.
All application queries go through the Drizzle query builder (dialect-portable); no raw SQLite-only SQL remains.
`createApp` runs migrations at startup and `GET /api/ready` pings the database (SELECT 1).

| Area | Tables |
|---|---|
| Identity | `users`, `user_profiles`, `user_sessions` |
| Licenses | `licenses` (hash+prefix only), `license_activations` |
| DM | `conversations`, `conversation_members`, `messages`, `message_attachments`, `message_reactions` |
| Groups | `groups`, `group_members`, `group_invites`, `group_join_requests` |
| Channels | `channels`, `channel_members`, `channel_invites`, `channel_posts` |
| Social graph / moderation | `notifications`, `blocked_users`, `moderation_reports` |
| Admin | `admin_roles`, `admin_permissions`, `audit_logs`, `system_config` |

Type mapping (SQLite → MariaDB): UUID PKs `text` → `varchar(36)`; `timestamp_ms` integers → `datetime(3)`
(`fsp:3`, returned as JS `Date` in `date` mode); flags `integer` → `int` (0/1); short indexed strings
(username, codes, key hashes, roles/status) → `varchar`; bodies/bios → `text`. JSON columns are not used.
Enums are `varchar` + application-level Zod validation (compatible with both dialects).

## Transactions
- **License activation** (the critical path): MariaDB uses a real transaction with
  `SELECT … FOR UPDATE` on the license row — concurrent attempts serialize; exactly one wins
  (verified by test with 5 simultaneous attempts). SQLite uses a synchronous better-sqlite3 transaction.
- **Message creation** (DM/group on MariaDB): message insert + attachment linking in one transaction.
- Failed activation rolls back: the license row is left `unused` (tested).

## Commands
```bash
npm run db:generate     # regenerate BOTH dialect migrations after schema edits
npm run db:migrate      # apply migrations for the DATABASE_URL dialect
# MariaDB only, explicit:
npx drizzle-kit migrate --config=drizzle.config.mysql.ts   # (in apps/api, MYSQL_URL set)
```

## Verified against real MariaDB 10.11.20
Integration suite (`tests/mariadb.test.ts`, gated by `TEST_MYSQL_URL`) runs the full flow on a real
server: migrations create exactly the 25 app tables, license/group/channel/DM flows pass,
5-way concurrent activation yields exactly one winner, failed activation leaves state unchanged.
Local rig: `bash apps/api/scripts/dev-services.sh up` (Docker MariaDB on :3307 + Redis).

## Backup / restore
`deploy/backup.sh` (`mysqldump --single-transaction | gzip`, 14-day retention) and
`deploy/restore.sh` — round-trip verified (25 tables + rows intact after restore).
