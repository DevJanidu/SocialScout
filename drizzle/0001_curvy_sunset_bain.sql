CREATE TABLE `action_dedupe_ledger` (
	`dedupe_key` text PRIMARY KEY NOT NULL,
	`action_type` text NOT NULL,
	`entity_id` text,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`result_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_action_dedupe_type` ON `action_dedupe_ledger` (`action_type`);--> statement-breakpoint
CREATE TABLE `reliability_events` (
	`id` text PRIMARY KEY NOT NULL,
	`category` text NOT NULL,
	`component` text NOT NULL,
	`task_id` text,
	`detail` text NOT NULL,
	`metadata_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_reliability_events_category` ON `reliability_events` (`category`,`created_at`);--> statement-breakpoint
CREATE TABLE `task_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`step_name` text NOT NULL,
	`step_index` integer NOT NULL,
	`state_json` text DEFAULT '{}' NOT NULL,
	`completed_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task_queue`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_task_checkpoints_task_step` ON `task_checkpoints` (`task_id`,`step_name`);--> statement-breakpoint
CREATE INDEX `idx_task_checkpoints_task` ON `task_checkpoints` (`task_id`);