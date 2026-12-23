CREATE TABLE `admin_permissions` (
	`id` varchar(36) NOT NULL,
	`role_id` varchar(36) NOT NULL,
	`permission` varchar(128) NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `admin_permissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_admin_perm` UNIQUE(`role_id`,`permission`)
);
--> statement-breakpoint
CREATE TABLE `admin_roles` (
	`id` varchar(36) NOT NULL,
	`name` varchar(64) NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `admin_roles_id` PRIMARY KEY(`id`),
	CONSTRAINT `admin_roles_name_unique` UNIQUE(`name`)
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` varchar(36) NOT NULL,
	`actor_id` varchar(36),
	`action` varchar(128) NOT NULL,
	`target` text,
	`details` text,
	`created_at` datetime NOT NULL,
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `blocked_users` (
	`id` varchar(36) NOT NULL,
	`blocker_id` varchar(36) NOT NULL,
	`blocked_id` varchar(36) NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `blocked_users_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_block` UNIQUE(`blocker_id`,`blocked_id`)
);
--> statement-breakpoint
CREATE TABLE `channel_invites` (
	`id` varchar(36) NOT NULL,
	`channel_id` varchar(36) NOT NULL,
	`code` varchar(191) NOT NULL,
	`expires_at` datetime,
	`revoked` int NOT NULL DEFAULT 0,
	`created_by` varchar(36),
	`created_at` datetime NOT NULL,
	CONSTRAINT `channel_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `channel_invites_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `channel_members` (
	`id` varchar(36) NOT NULL,
	`channel_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`role` varchar(32) NOT NULL DEFAULT 'subscriber',
	`notif_muted` int NOT NULL DEFAULT 0,
	`created_at` datetime NOT NULL,
	CONSTRAINT `channel_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_channel_member` UNIQUE(`channel_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `channel_posts` (
	`id` varchar(36) NOT NULL,
	`channel_id` varchar(36) NOT NULL,
	`author_id` varchar(36) NOT NULL,
	`body` text NOT NULL DEFAULT (''),
	`pinned` int NOT NULL DEFAULT 0,
	`views` int NOT NULL DEFAULT 0,
	`created_at` datetime NOT NULL,
	CONSTRAINT `channel_posts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`is_public` int NOT NULL DEFAULT 1,
	`owner_id` varchar(36) NOT NULL,
	`photo_url` text,
	`created_at` datetime NOT NULL,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `channels_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `conversation_members` (
	`id` varchar(36) NOT NULL,
	`conversation_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`last_read_at` datetime,
	`muted` int NOT NULL DEFAULT 0,
	CONSTRAINT `conversation_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_conv_member` UNIQUE(`conversation_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` varchar(36) NOT NULL,
	`created_at` datetime NOT NULL,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `conversations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `group_invites` (
	`id` varchar(36) NOT NULL,
	`group_id` varchar(36) NOT NULL,
	`code` varchar(191) NOT NULL,
	`expires_at` datetime,
	`revoked` int NOT NULL DEFAULT 0,
	`created_by` varchar(36),
	`created_at` datetime NOT NULL,
	CONSTRAINT `group_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `group_invites_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `group_join_requests` (
	`id` varchar(36) NOT NULL,
	`group_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`status` varchar(32) NOT NULL DEFAULT 'pending',
	`created_at` datetime NOT NULL,
	CONSTRAINT `group_join_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_join_req` UNIQUE(`group_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `group_members` (
	`id` varchar(36) NOT NULL,
	`group_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`role` varchar(32) NOT NULL DEFAULT 'member',
	`banned` int NOT NULL DEFAULT 0,
	`muted_until` datetime,
	`notif_muted` int NOT NULL DEFAULT 0,
	`last_read_at` datetime,
	`created_at` datetime NOT NULL,
	CONSTRAINT `group_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_group_member` UNIQUE(`group_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `groups` (
	`id` varchar(36) NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`is_public` int NOT NULL DEFAULT 1,
	`owner_id` varchar(36) NOT NULL,
	`photo_url` text,
	`max_members` int NOT NULL DEFAULT 200,
	`created_at` datetime NOT NULL,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `groups_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `license_activations` (
	`id` varchar(36) NOT NULL,
	`license_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `license_activations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `licenses` (
	`id` varchar(36) NOT NULL,
	`key_hash` varchar(64) NOT NULL,
	`key_prefix` varchar(16) NOT NULL,
	`status` varchar(32) NOT NULL DEFAULT 'unused',
	`expires_at` datetime,
	`bound_user_id` varchar(36),
	`activated_at` datetime,
	`revoked_at` datetime,
	`created_by` varchar(36),
	`note` text,
	`created_at` datetime NOT NULL,
	CONSTRAINT `licenses_id` PRIMARY KEY(`id`),
	CONSTRAINT `licenses_key_hash_unique` UNIQUE(`key_hash`)
);
--> statement-breakpoint
CREATE TABLE `message_attachments` (
	`id` varchar(36) NOT NULL,
	`message_id` varchar(36),
	`post_id` varchar(36),
	`user_id` varchar(36) NOT NULL,
	`url` text NOT NULL,
	`mime` varchar(128),
	`size` int,
	`kind` varchar(32),
	`file_name` varchar(255),
	`created_at` datetime NOT NULL,
	CONSTRAINT `message_attachments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `message_reactions` (
	`id` varchar(36) NOT NULL,
	`message_id` varchar(36),
	`post_id` varchar(36),
	`user_id` varchar(36) NOT NULL,
	`emoji` varchar(16) NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `message_reactions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` varchar(36) NOT NULL,
	`conversation_id` varchar(36),
	`group_id` varchar(36),
	`sender_id` varchar(36) NOT NULL,
	`body` text NOT NULL DEFAULT (''),
	`reply_to_id` varchar(36),
	`pinned` int NOT NULL DEFAULT 0,
	`edited_at` datetime,
	`deleted_at` datetime,
	`created_at` datetime NOT NULL,
	CONSTRAINT `messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `moderation_reports` (
	`id` varchar(36) NOT NULL,
	`reporter_id` varchar(36) NOT NULL,
	`target_type` varchar(32) NOT NULL,
	`target_id` varchar(36) NOT NULL,
	`reason` text,
	`status` varchar(32) NOT NULL DEFAULT 'open',
	`created_at` datetime NOT NULL,
	CONSTRAINT `moderation_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`type` varchar(32) NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`ref_type` varchar(32),
	`ref_id` varchar(36),
	`is_read` int NOT NULL DEFAULT 0,
	`created_at` datetime NOT NULL,
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `system_config` (
	`key` varchar(191) NOT NULL,
	`value` text,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `system_config_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `user_profiles` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`display_name` varchar(191),
	`bio` text,
	`created_at` datetime NOT NULL,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `user_profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_profiles_user_id_unique` UNIQUE(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `user_sessions` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`token_hash` varchar(64) NOT NULL,
	`expires_at` datetime NOT NULL,
	`created_at` datetime NOT NULL,
	CONSTRAINT `user_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_sessions_token_hash_unique` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` varchar(36) NOT NULL,
	`telegram_id` int NOT NULL,
	`username` varchar(191),
	`first_name` varchar(191),
	`last_name` varchar(191),
	`photo_url` text,
	`role` varchar(32) NOT NULL DEFAULT 'user',
	`suspended` int NOT NULL DEFAULT 0,
	`language` varchar(8) NOT NULL DEFAULT 'en',
	`online_privacy` varchar(32) NOT NULL DEFAULT 'everyone',
	`last_seen_privacy` varchar(32) NOT NULL DEFAULT 'everyone',
	`last_seen_at` datetime,
	`created_at` datetime NOT NULL,
	`updated_at` datetime NOT NULL,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_telegram_id_unique` UNIQUE(`telegram_id`),
	CONSTRAINT `users_username_unique` UNIQUE(`username`)
);
--> statement-breakpoint
CREATE INDEX `idx_post_channel` ON `channel_posts` (`channel_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_licenses_prefix` ON `licenses` (`key_prefix`);--> statement-breakpoint
CREATE INDEX `idx_licenses_status` ON `licenses` (`status`);--> statement-breakpoint
CREATE INDEX `idx_msg_conv` ON `messages` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_msg_group` ON `messages` (`group_id`,`created_at`);