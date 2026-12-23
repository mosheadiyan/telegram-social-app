# API Reference

Base: same origin as the Mini App (Vite proxies `/api` → `:3001` in dev).
Auth: `Authorization: Bearer <JWT>` (from Telegram or dev login). Social routes
additionally require an active license (403 `LICENSE_REQUIRED` otherwise).

## Auth & account
| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/telegram` | `{initData}` → `{token,user,licensed}` (official HMAC validation) |
| POST | `/api/auth/dev` | **dev only** (`APP_ENV=development`) `{telegramId?,username?,firstName?}` |
| GET | `/api/me` | current user + license status |
| PATCH | `/api/me/profile` | displayName, bio, username, photoUrl, language (`en`/`my`), privacy |
| GET | `/api/me/blocked` | blocked users |
| POST/DELETE | `/api/users/:id/block` | block / unblock |
| POST | `/api/reports` | `{targetType,targetId,reason}` |
| POST | `/api/uploads` | multipart file → attachment (image/video/audio/pdf, size-limited) |
| GET | `/uploads/:file` | serve local-storage file |

## Licenses
| POST | `/api/licenses/activate` | `{key}` — one-time, binds to user (rate-limited) |
| GET | `/api/admin/licenses?q=&status=` | admin list (hashes never returned) |
| POST | `/api/admin/licenses` | `{count,lifetime?,expiresAt?,note?}` → raw `keys` **once** |
| POST | `/api/admin/licenses/:id/revoke` | immediate access cut |
| PATCH | `/api/admin/licenses/:id` | `{lifetime:true}` or `{expiresAt}` |

## Private chat
`GET /api/conversations` (unread counts, last message) · `POST /api/conversations {userId}` ·
`GET /api/conversations/:id/messages?cursor=&limit=` (cursor pagination) ·
`POST /api/conversations/:id/messages {body,replyToId?,attachmentIds?}` ·
`POST .../read`, `POST .../mute` ·
`PATCH /api/messages/:id` (edit own) · `DELETE /api/messages/:id` (own/moderator) ·
`POST /api/messages/:id/reactions {emoji}` (toggle)

## Groups
`GET/POST /api/groups` · `GET/PATCH /api/groups/:id` · `POST /:id/join` (public: join, private: join-request) ·
`POST /api/groups/join-by-invite {code}` · `POST /:id/leave` ·
`GET /:id/members` · `POST /:id/messages`, `GET /:id/messages?cursor=` (membership required) ·
`POST /:id/pin/:messageId` · `POST /:id/read`, `POST /:id/mute-me` ·
`POST /:id/members/:userId/kick|ban|promote` (owner/admin) ·
`POST /:id/invites`, `GET /:id/invites`, `DELETE /:id/invites/:inviteId` (revoke) ·
`GET /:id/join-requests`, `PATCH /:id/join-requests/:id {action}`

## Channels
`GET/POST /api/channels` · `GET /api/channels/:id` ·
`POST /:id/subscribe`, `POST /:id/unsubscribe`, `POST /api/channels/join-by-invite` ·
`GET /:id/posts?cursor=`, `POST /:id/posts` (owner/admin only) ·
`POST /:id/posts/:postId/view` (view counter) · `POST .../pin`, `POST .../reactions` ·
`GET /:id/members`, `POST /:id/invites`, `DELETE /:id/invites/:inviteId`

## Discover & notifications
`GET /api/discover?q=&type=all|users|groups|channels` ·
`GET /api/notifications` · `PATCH /api/notifications/read` · `PATCH /api/notifications/:id/read`

## Admin (RBAC: moderator ⊆ admin ⊆ superadmin)
`GET /api/admin/stats` · `GET /api/admin/users?q=` · `POST /api/admin/users/:id/suspend|reactivate` ·
`PATCH /api/admin/users/:id/role` (superadmin only) ·
`GET /api/admin/groups`, `GET /api/admin/channels`, `DELETE /api/admin/groups/:id`, `DELETE /api/admin/channels/:id` ·
`GET /api/admin/reports`, `PATCH /api/admin/reports/:id` ·
`GET /api/admin/audit-logs` · `GET/PATCH /api/admin/config` · `GET /api/admin/roles` ·
`POST /api/admin/bootstrap {secret}` (promote caller via `ADMIN_BOOTSTRAP_SECRET`)

## Telegram bot
`POST /telegram/webhook` — verifies `X-Telegram-Bot-Api-Secret-Token`, handles `/start`/`/help`/`/app` with an “Open Mini App” `web_app` button. · `GET /api/telegram/bot-info`, `GET /api/health`

## Socket.IO events
Client→server: `message:send {conversationId|groupId,body,replyToId,attachmentIds}` (ack `{ok,message}`), `typing {conversationId|groupId}`, `message:read {conversationId|groupId}`.
Server→client: `message`, `message:update`, `post`, `notification`, `typing`, `read`, `group:members`, `conversation:new`, `presence`.
Handshake requires a valid JWT **and** an active license; rooms are joined server-side from DB memberships only.
