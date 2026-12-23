// MariaDB/MySQL dialect schema — identical table/column names, indexes and
// relationships to db/schema.ts (SQLite). Generated/verified against MariaDB 10.11.
import { mysqlTable, varchar, text, int, bigint, datetime, uniqueIndex, index } from 'drizzle-orm/mysql-core';
import { randomUUID } from 'node:crypto';

const id = () => varchar('id', { length: 36 }).primaryKey().$defaultFn(() => randomUUID());
const ts = (name: string) => datetime(name, { mode: 'date', fsp: 3 }).notNull().$defaultFn(() => new Date());
const created = () => ({ createdAt: ts('created_at') });
const uid = (name: string) => varchar(name, { length: 36 });

export const users = mysqlTable('users', {
  // Telegram user IDs exceed signed 32-bit int (e.g. 9.2e9) — MUST be bigint (mode number: < 2^53).
  id: id(), telegramId: bigint('telegram_id', { mode: 'number' }).notNull().unique(),
  username: varchar('username', { length: 191 }).unique(), firstName: varchar('first_name', { length: 191 }), lastName: varchar('last_name', { length: 191 }),
  photoUrl: text('photo_url'), role: varchar('role', { length: 32 }).notNull().default('user'),
  suspended: int('suspended').notNull().default(0),
  language: varchar('language', { length: 8 }).notNull().default('en'),
  onlinePrivacy: varchar('online_privacy', { length: 32 }).notNull().default('everyone'),
  lastSeenPrivacy: varchar('last_seen_privacy', { length: 32 }).notNull().default('everyone'),
  lastSeenAt: datetime('last_seen_at', { mode: 'date', fsp: 3 }),
  ...created(), updatedAt: ts('updated_at'),
});
export const userProfiles = mysqlTable('user_profiles', {
  id: id(), userId: uid('user_id').notNull().unique(), displayName: varchar('display_name', { length: 191 }), bio: text('bio'), ...created(), updatedAt: ts('updated_at'),
});
export const userSessions = mysqlTable('user_sessions', {
  id: id(), userId: uid('user_id').notNull(), tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }).notNull(), ...created(),
});
export const licenses = mysqlTable('licenses', {
  id: id(), keyHash: varchar('key_hash', { length: 64 }).notNull().unique(), keyPrefix: varchar('key_prefix', { length: 16 }).notNull(),
  status: varchar('status', { length: 32 }).notNull().default('unused'),
  expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }),
  boundUserId: uid('bound_user_id'), activatedAt: datetime('activated_at', { mode: 'date', fsp: 3 }),
  revokedAt: datetime('revoked_at', { mode: 'date', fsp: 3 }), createdBy: uid('created_by'), note: text('note'), ...created(),
}, (t) => [index('idx_licenses_prefix').on(t.keyPrefix), index('idx_licenses_status').on(t.status)]);
export const licenseActivations = mysqlTable('license_activations', {
  id: id(), licenseId: uid('license_id').notNull(), userId: uid('user_id').notNull(), ...created(),
});
export const conversations = mysqlTable('conversations', { id: id(), ...created(), updatedAt: ts('updated_at') });
export const conversationMembers = mysqlTable('conversation_members', {
  id: id(), conversationId: uid('conversation_id').notNull(), userId: uid('user_id').notNull(),
  lastReadAt: datetime('last_read_at', { mode: 'date', fsp: 3 }), muted: int('muted').notNull().default(0),
}, (t) => [uniqueIndex('uq_conv_member').on(t.conversationId, t.userId)]);
export const messages = mysqlTable('messages', {
  id: id(), conversationId: uid('conversation_id'), groupId: uid('group_id'),
  senderId: uid('sender_id').notNull(), body: text('body').notNull().default(''), replyToId: uid('reply_to_id'),
  pinned: int('pinned').notNull().default(0), editedAt: datetime('edited_at', { mode: 'date', fsp: 3 }),
  deletedAt: datetime('deleted_at', { mode: 'date', fsp: 3 }), ...created(),
}, (t) => [index('idx_msg_conv').on(t.conversationId, t.createdAt), index('idx_msg_group').on(t.groupId, t.createdAt)]);
export const messageAttachments = mysqlTable('message_attachments', {
  id: id(), messageId: uid('message_id'), postId: uid('post_id'), userId: uid('user_id').notNull(),
  url: text('url').notNull(), mime: varchar('mime', { length: 128 }), size: int('size'), kind: varchar('kind', { length: 32 }), fileName: varchar('file_name', { length: 255 }), ...created(),
});
export const messageReactions = mysqlTable('message_reactions', {
  id: id(), messageId: uid('message_id'), postId: uid('post_id'), userId: uid('user_id').notNull(), emoji: varchar('emoji', { length: 16 }).notNull(), ...created(),
});
export const groups = mysqlTable('groups', {
  id: id(), name: text('name').notNull(), description: text('description'), isPublic: int('is_public').notNull().default(1),
  ownerId: uid('owner_id').notNull(), photoUrl: text('photo_url'), maxMembers: int('max_members').notNull().default(200), ...created(), updatedAt: ts('updated_at'),
});
export const groupMembers = mysqlTable('group_members', {
  id: id(), groupId: uid('group_id').notNull(), userId: uid('user_id').notNull(),
  role: varchar('role', { length: 32 }).notNull().default('member'),
  banned: int('banned').notNull().default(0), mutedUntil: datetime('muted_until', { mode: 'date', fsp: 3 }),
  notifMuted: int('notif_muted').notNull().default(0), lastReadAt: datetime('last_read_at', { mode: 'date', fsp: 3 }), ...created(),
}, (t) => [uniqueIndex('uq_group_member').on(t.groupId, t.userId)]);
export const groupInvites = mysqlTable('group_invites', {
  id: id(), groupId: uid('group_id').notNull(), code: varchar('code', { length: 191 }).notNull().unique(),
  expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }), revoked: int('revoked').notNull().default(0), createdBy: uid('created_by'), ...created(),
});
export const groupJoinRequests = mysqlTable('group_join_requests', {
  id: id(), groupId: uid('group_id').notNull(), userId: uid('user_id').notNull(), status: varchar('status', { length: 32 }).notNull().default('pending'), ...created(),
}, (t) => [uniqueIndex('uq_join_req').on(t.groupId, t.userId)]);
export const channels = mysqlTable('channels', {
  id: id(), name: text('name').notNull(), description: text('description'), isPublic: int('is_public').notNull().default(1),
  ownerId: uid('owner_id').notNull(), photoUrl: text('photo_url'), ...created(), updatedAt: ts('updated_at'),
});
export const channelMembers = mysqlTable('channel_members', {
  id: id(), channelId: uid('channel_id').notNull(), userId: uid('user_id').notNull(),
  role: varchar('role', { length: 32 }).notNull().default('subscriber'),
  notifMuted: int('notif_muted').notNull().default(0), ...created(),
}, (t) => [uniqueIndex('uq_channel_member').on(t.channelId, t.userId)]);
export const channelInvites = mysqlTable('channel_invites', {
  id: id(), channelId: uid('channel_id').notNull(), code: varchar('code', { length: 191 }).notNull().unique(),
  expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }), revoked: int('revoked').notNull().default(0), createdBy: uid('created_by'), ...created(),
});
export const channelPosts = mysqlTable('channel_posts', {
  id: id(), channelId: uid('channel_id').notNull(), authorId: uid('author_id').notNull(),
  body: text('body').notNull().default(''), pinned: int('pinned').notNull().default(0), views: int('views').notNull().default(0), ...created(),
}, (t) => [index('idx_post_channel').on(t.channelId, t.createdAt)]);
export const notifications = mysqlTable('notifications', {
  id: id(), userId: uid('user_id').notNull(), type: varchar('type', { length: 32 }).notNull(), title: text('title').notNull(), body: text('body'),
  refType: varchar('ref_type', { length: 32 }), refId: uid('ref_id'), isRead: int('is_read').notNull().default(0), ...created(),
});
export const blockedUsers = mysqlTable('blocked_users', {
  id: id(), blockerId: uid('blocker_id').notNull(), blockedId: uid('blocked_id').notNull(), ...created(),
}, (t) => [uniqueIndex('uq_block').on(t.blockerId, t.blockedId)]);
export const moderationReports = mysqlTable('moderation_reports', {
  id: id(), reporterId: uid('reporter_id').notNull(), targetType: varchar('target_type', { length: 32 }).notNull(), targetId: uid('target_id').notNull(),
  reason: text('reason'), status: varchar('status', { length: 32 }).notNull().default('open'), ...created(),
});
export const adminRoles = mysqlTable('admin_roles', { id: id(), name: varchar('name', { length: 64 }).notNull().unique(), ...created() });
export const adminPermissions = mysqlTable('admin_permissions', {
  id: id(), roleId: uid('role_id').notNull(), permission: varchar('permission', { length: 128 }).notNull(), ...created(),
}, (t) => [uniqueIndex('uq_admin_perm').on(t.roleId, t.permission)]);
export const auditLogs = mysqlTable('audit_logs', {
  id: id(), actorId: uid('actor_id'), action: varchar('action', { length: 128 }).notNull(), target: text('target'), details: text('details'), ...created(),
});
export const systemConfig = mysqlTable('system_config', { key: varchar('key', { length: 191 }).primaryKey(), value: text('value'), updatedAt: ts('updated_at') });
