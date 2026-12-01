ALTER TABLE `ai_connections` ADD `rate_limit_rpm` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_connections` ADD `quota_reset_hour_utc` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_connections` ADD `cli_path` text;--> statement-breakpoint
ALTER TABLE `ai_connections` ADD `cli_version` text;--> statement-breakpoint
ALTER TABLE `ai_connections` ADD `detected_routes_json` text DEFAULT '[]' NOT NULL;