ALTER TABLE `admin_permissions` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `admin_roles` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `audit_logs` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `blocked_users` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_invites` MODIFY COLUMN `expires_at` datetime(3);--> statement-breakpoint
ALTER TABLE `channel_invites` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_members` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_posts` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `channels` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `channels` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `conversation_members` MODIFY COLUMN `last_read_at` datetime(3);--> statement-breakpoint
ALTER TABLE `conversations` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `group_invites` MODIFY COLUMN `expires_at` datetime(3);--> statement-breakpoint
ALTER TABLE `group_invites` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `group_join_requests` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `group_members` MODIFY COLUMN `muted_until` datetime(3);--> statement-breakpoint
ALTER TABLE `group_members` MODIFY COLUMN `last_read_at` datetime(3);--> statement-breakpoint
ALTER TABLE `group_members` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `groups` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `groups` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `license_activations` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `licenses` MODIFY COLUMN `expires_at` datetime(3);--> statement-breakpoint
ALTER TABLE `licenses` MODIFY COLUMN `activated_at` datetime(3);--> statement-breakpoint
ALTER TABLE `licenses` MODIFY COLUMN `revoked_at` datetime(3);--> statement-breakpoint
ALTER TABLE `licenses` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `message_attachments` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `message_reactions` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` MODIFY COLUMN `edited_at` datetime(3);--> statement-breakpoint
ALTER TABLE `messages` MODIFY COLUMN `deleted_at` datetime(3);--> statement-breakpoint
ALTER TABLE `messages` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `moderation_reports` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `notifications` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `system_config` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `user_profiles` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `user_profiles` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `user_sessions` MODIFY COLUMN `expires_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `user_sessions` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `last_seen_at` datetime(3);--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `created_at` datetime(3) NOT NULL;--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `updated_at` datetime(3) NOT NULL;