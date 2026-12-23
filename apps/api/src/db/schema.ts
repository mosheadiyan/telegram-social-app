import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import { randomUUID } from 'node:crypto';

const id = () => text('id').primaryKey().$defaultFn(() => randomUUID());
const ts = (name: string) => integer(name, { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date());
const created = () => ({ createdAt: ts('created_at') });

export const users = sqliteTable('users', {
  id: id(), telegramId: integer('telegram_id').notNull().unique(),
  username: text('username').unique(), firstName: text('first_name'), lastName: text('last_name'),
  photoUrl: text('photo_url'), role: text('role').notNull().default('user'), // user|moderator|admin|superadmin
  suspended: integer('suspended').notNull().default(0),
  language: text('language').notNull().default('en'),
  onlinePrivacy: text('online_privacy').notNull().default('everyone'),
  lastSeenPrivacy: text('last_seen_privacy').notNull().default('everyone'),
  lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }),
  ...created(), updatedAt: ts('updated_at'),
});
export const userProfiles = sqliteTable('user_profiles', {
  id: id(), userId: text('user_id').notNull().unique(), displayName: text('display_name'), bio: text('bio'), ...created(), updatedAt: ts('updated_at'),
});
export const userSessions = sqliteTable('user_sessions', {
  id: id(), userId: text('user_id').notNull(), tokenHash: text('token_hash').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(), ...created(),
});
export const licenses = sqliteTable('licenses', {
  id: id(), keyHash: text('key_hash').notNull().unique(), keyPrefix: text('key_prefix').notNull(),
  status: text('status').notNull().default('unused'), // unused|active|expired|revoked
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
  boundUserId: text('bound_user_id'), activatedAt: integer('activated_at', { mode: 'timestamp_ms' }),
  revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }), createdBy: text('created_by'), note: text('note'), ...created(),
}, (t) => [index('idx_licenses_prefix').on(t.keyPrefix), index('idx_licenses_status').on(t.status)]);
export const licenseActivations = sqliteTable('license_activations', {
  id: id(), licenseId: text('license_id').notNull(), userId: text('user_id').notNull(), ...created(),
});
export const conversations = sqliteTable('conversations', { id: id(), ...created(), updatedAt: ts('updated_at') });
export const conversationMembers = sqliteTable('conversation_members', {
  id: id(), conversationId: text('conversation_id').notNull(), userId: text('user_id').notNull(),
  lastReadAt: integer('last_read_at', { mode: 'timestamp_ms' }), muted: integer('muted').notNull().default(0),
}, (t) => [uniqueIndex('uq_conv_member').on(t.conversationId, t.userId)]);
export const messages = sqliteTable('messages', {
  id: id(), conversationId: text('conversation_id'), groupId: text('group_id'),
  senderId: text('sender_id').notNull(), body: text('body').notNull().default(''), replyToId: text('reply_to_id'),
  pinned: integer('pinned').notNull().default(0), editedAt: integer('edited_at', { mode: 'timestamp_ms' }),
  deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }), ...created(),
}, (t) => [index('idx_msg_conv').on(t.conversationId, t.createdAt), index('idx_msg_group').on(t.groupId, t.createdAt)]);
export const messageAttachments = sqliteTable('message_attachments', {
  id: id(), messageId: text('message_id'), postId: text('post_id'), userId: text('user_id').notNull(),
  url: text('url').notNull(), mime: text('mime'), size: integer('size'), kind: text('kind'), fileName: text('file_name'), ...created(),
});
export const messageReactions = sqliteTable('message_reactions', {
  id: id(), messageId: text('message_id'), postId: text('post_id'), userId: text('user_id').notNull(), emoji: text('emoji').notNull(), ...created(),
});
export const groups = sqliteTable('groups', {
  id: id(), name: text('name').notNull(), description: text('description'), isPublic: integer('is_public').notNull().default(1),
  ownerId: text('owner_id').notNull(), photoUrl: text('photo_url'), maxMembers: integer('max_members').notNull().default(200), ...created(), updatedAt: ts('updated_at'),
});
export const groupMembers = sqliteTable('group_members', {
  id: id(), groupId: text('group_id').notNull(), userId: text('user_id').notNull(),
  role: text('role').notNull().default('member'), // owner|admin|moderator|member
  banned: integer('banned').notNull().default(0), mutedUntil: integer('muted_until', { mode: 'timestamp_ms' }),
  notifMuted: integer('notif_muted').notNull().default(0), lastReadAt: integer('last_read_at', { mode: 'timestamp_ms' }), ...created(),
}, (t) => [uniqueIndex('uq_group_member').on(t.groupId, t.userId)]);
export const groupInvites = sqliteTable('group_invites', {
  id: id(), groupId: text('group_id').notNull(), code: text('code').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }), revoked: integer('revoked').notNull().default(0), createdBy: text('created_by'), ...created(),
});
export const groupJoinRequests = sqliteTable('group_join_requests', {
  id: id(), groupId: text('group_id').notNull(), userId: text('user_id').notNull(), status: text('status').notNull().default('pending'), ...created(),
}, (t) => [uniqueIndex('uq_join_req').on(t.groupId, t.userId)]);
export const channels = sqliteTable('channels', {
  id: id(), name: text('name').notNull(), description: text('description'), isPublic: integer('is_public').notNull().default(1),
  ownerId: text('owner_id').notNull(), photoUrl: text('photo_url'), ...created(), updatedAt: ts('updated_at'),
});
export const channelMembers = sqliteTable('channel_members', {
  id: id(), channelId: text('channel_id').notNull(), userId: text('user_id').notNull(),
  role: text('role').notNull().default('subscriber'), // owner|admin|subscriber
  notifMuted: integer('notif_muted').notNull().default(0), ...created(),
}, (t) => [uniqueIndex('uq_channel_member').on(t.channelId, t.userId)]);
export const channelInvites = sqliteTable('channel_invites', {
  id: id(), channelId: text('channel_id').notNull(), code: text('code').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }), revoked: integer('revoked').notNull().default(0), createdBy: text('created_by'), ...created(),
});
export const channelPosts = sqliteTable('channel_posts', {
  id: id(), channelId: text('channel_id').notNull(), authorId: text('author_id').notNull(),
  body: text('body').notNull().default(''), pinned: integer('pinned').notNull().default(0), views: integer('views').notNull().default(0), ...created(),
}, (t) => [index('idx_post_channel').on(t.channelId, t.createdAt)]);
export const notifications = sqliteTable('notifications', {
  id: id(), userId: text('user_id').notNull(), type: text('type').notNull(), title: text('title').notNull(), body: text('body'),
  refType: text('ref_type'), refId: text('ref_id'), isRead: integer('is_read').notNull().default(0), ...created(),
});
export const blockedUsers = sqliteTable('blocked_users', {
  id: id(), blockerId: text('blocker_id').notNull(), blockedId: text('blocked_id').notNull(), ...created(),
}, (t) => [uniqueIndex('uq_block').on(t.blockerId, t.blockedId)]);
export const moderationReports = sqliteTable('moderation_reports', {
  id: id(), reporterId: text('reporter_id').notNull(), targetType: text('target_type').notNull(), targetId: text('target_id').notNull(),
  reason: text('reason'), status: text('status').notNull().default('open'), ...created(),
});
export const adminRoles = sqliteTable('admin_roles', { id: id(), name: text('name').notNull().unique(), ...created() });
export const adminPermissions = sqliteTable('admin_permissions', {
  id: id(), roleId: text('role_id').notNull(), permission: text('permission').notNull(), ...created(),
}, (t) => [uniqueIndex('uq_admin_perm').on(t.roleId, t.permission)]);
export const auditLogs = sqliteTable('audit_logs', {
  id: id(), actorId: text('actor_id'), action: text('action').notNull(), target: text('target'), details: text('details'), ...created(),
});
export const systemConfig = sqliteTable('system_config', { key: text('key').primaryKey(), value: text('value'), updatedAt: ts('updated_at') });
