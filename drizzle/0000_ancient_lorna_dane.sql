CREATE TABLE `activity_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`level` text DEFAULT 'info' NOT NULL,
	`category` text NOT NULL,
	`message` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`metadata_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_activity_logs_created` ON `activity_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_activity_logs_level_cat` ON `activity_logs` (`level`,`category`);--> statement-breakpoint
CREATE TABLE `agent_memory` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`memory_key` text NOT NULL,
	`value_json` text NOT NULL,
	`expires_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_agent_memory_key` ON `agent_memory` (`agent_id`,`memory_key`);--> statement-breakpoint
CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`task_id` text,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`completed_at` text,
	`duration_ms` integer,
	`summary` text,
	`error_message` text,
	`tokens_used` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_runs_agent` ON `agent_runs` (`agent_id`);--> statement-breakpoint
CREATE INDEX `idx_agent_runs_started` ON `agent_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_type` text NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'idle' NOT NULL,
	`assigned_connection_id` text,
	`schedule_cron` text,
	`execution_budget_daily` integer DEFAULT 100 NOT NULL,
	`executions_today` integer DEFAULT 0 NOT NULL,
	`budget_date_key` text NOT NULL,
	`last_run_at` text,
	`next_scheduled_run_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`assigned_connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_agent_type_unique` ON `agents` (`agent_type`);--> statement-breakpoint
CREATE INDEX `idx_agents_status` ON `agents` (`status`);--> statement-breakpoint
CREATE TABLE `ai_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_type` text NOT NULL,
	`name` text NOT NULL,
	`auth_method` text DEFAULT 'api_key' NOT NULL,
	`secret_ref` text,
	`api_key_hint` text,
	`base_url` text DEFAULT '' NOT NULL,
	`model_identifier` text,
	`default_model` text,
	`enabled` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'not_configured' NOT NULL,
	`request_timeout_ms` integer DEFAULT 30000 NOT NULL,
	`max_output_tokens` integer DEFAULT 1024 NOT NULL,
	`daily_request_budget` integer DEFAULT 250 NOT NULL,
	`monthly_token_budget` integer DEFAULT 2000000 NOT NULL,
	`allow_premium_routing` integer DEFAULT false NOT NULL,
	`capabilities_json` text DEFAULT '[]' NOT NULL,
	`last_successful_request_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_ai_connections_provider_type` ON `ai_connections` (`provider_type`);--> statement-breakpoint
CREATE INDEX `idx_ai_connections_enabled` ON `ai_connections` (`enabled`);--> statement-breakpoint
CREATE TABLE `ai_models` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`model_id` text NOT NULL,
	`display_name` text NOT NULL,
	`context_window` integer,
	`max_output_tokens` integer,
	`capabilities_json` text DEFAULT '[]' NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`is_available` integer DEFAULT true NOT NULL,
	`discovered_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_ai_models_conn_model` ON `ai_models` (`connection_id`,`model_id`);--> statement-breakpoint
CREATE INDEX `idx_ai_models_connection` ON `ai_models` (`connection_id`);--> statement-breakpoint
CREATE TABLE `ai_request_cache` (
	`cache_key` text PRIMARY KEY NOT NULL,
	`task_category` text NOT NULL,
	`model_id` text NOT NULL,
	`prompt_hash` text NOT NULL,
	`response_text` text NOT NULL,
	`response_json` text,
	`hit_count` integer DEFAULT 0 NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`last_accessed_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_ai_request_cache_expires` ON `ai_request_cache` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_ai_request_cache_category` ON `ai_request_cache` (`task_category`);--> statement-breakpoint
CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text,
	`provider_type` text NOT NULL,
	`model_id` text NOT NULL,
	`task_category` text NOT NULL,
	`task_id` text,
	`prompt_tokens` integer DEFAULT 0 NOT NULL,
	`completion_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`latency_ms` integer DEFAULT 0 NOT NULL,
	`cached` integer DEFAULT false NOT NULL,
	`success` integer DEFAULT true NOT NULL,
	`error_code` text,
	`date_key` text NOT NULL,
	`month_key` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_ai_usage_conn_date` ON `ai_usage` (`connection_id`,`date_key`);--> statement-breakpoint
CREATE INDEX `idx_ai_usage_conn_month` ON `ai_usage` (`connection_id`,`month_key`);--> statement-breakpoint
CREATE INDEX `idx_ai_usage_created` ON `ai_usage` (`created_at`);--> statement-breakpoint
CREATE TABLE `analytics_events` (
	`id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`numeric_value` integer,
	`payload_json` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_analytics_events_type_date` ON `analytics_events` (`event_type`,`created_at`);--> statement-breakpoint
CREATE TABLE `business_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`contact_type` text NOT NULL,
	`value` text NOT NULL,
	`source` text NOT NULL,
	`verified` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_business_contacts_business` ON `business_contacts` (`business_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_business_contacts_val` ON `business_contacts` (`business_id`,`contact_type`,`value`);--> statement-breakpoint
CREATE TABLE `businesses` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`country` text NOT NULL,
	`city` text,
	`industry` text NOT NULL,
	`website_url` text,
	`normalized_domain` text,
	`public_email` text,
	`public_phone` text,
	`instagram_url` text,
	`tiktok_url` text,
	`discovery_source` text NOT NULL,
	`discovered_at` text NOT NULL,
	`verification_status` text DEFAULT 'unverified' NOT NULL,
	`dedupe_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_businesses_dedupe` ON `businesses` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `idx_businesses_country_industry` ON `businesses` (`country`,`industry`);--> statement-breakpoint
CREATE INDEX `idx_businesses_domain` ON `businesses` (`normalized_domain`);--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`target_countries_json` text DEFAULT '[]' NOT NULL,
	`target_industries_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`daily_lead_target` integer DEFAULT 25 NOT NULL,
	`timezone` text DEFAULT 'America/New_York' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `engagement_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`lead_id` text NOT NULL,
	`platform` text NOT NULL,
	`target_url` text,
	`content_context` text NOT NULL,
	`draft_text` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`generated_by` text DEFAULT 'deterministic' NOT NULL,
	`dedupe_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_engagement_drafts_lead` ON `engagement_drafts` (`lead_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_engagement_drafts_dedupe` ON `engagement_drafts` (`lead_id`,`dedupe_hash`);--> statement-breakpoint
CREATE TABLE `engagement_history` (
	`id` text PRIMARY KEY NOT NULL,
	`lead_id` text NOT NULL,
	`draft_id` text,
	`platform` text NOT NULL,
	`action_type` text NOT NULL,
	`execution_mode` text DEFAULT 'user_assisted' NOT NULL,
	`target_url` text,
	`content_text` text,
	`outcome` text NOT NULL,
	`executed_at` text NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`draft_id`) REFERENCES `engagement_drafts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_engagement_history_lead` ON `engagement_history` (`lead_id`);--> statement-breakpoint
CREATE TABLE `lead_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`lead_id` text NOT NULL,
	`score` integer NOT NULL,
	`reasons_json` text DEFAULT '[]' NOT NULL,
	`scoring_version` text DEFAULT '1.0.0' NOT NULL,
	`calculated_by` text DEFAULT 'deterministic' NOT NULL,
	`calculated_at` text NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_lead_scores_lead` ON `lead_scores` (`lead_id`);--> statement-breakpoint
CREATE TABLE `leads` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`stage` text DEFAULT 'new' NOT NULL,
	`score` integer DEFAULT 0 NOT NULL,
	`ai_summary` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `leads_business_id_unique` ON `leads` (`business_id`);--> statement-breakpoint
CREATE INDEX `idx_leads_score` ON `leads` (`score`);--> statement-breakpoint
CREATE INDEX `idx_leads_stage` ON `leads` (`stage`);--> statement-breakpoint
CREATE TABLE `provider_health` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'not_configured' NOT NULL,
	`latency_ms` integer,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`circuit_state` text DEFAULT 'closed' NOT NULL,
	`circuit_opened_at` text,
	`retry_after_at` text,
	`last_checked_at` text,
	`last_error` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `ai_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `scheduled_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`job_type` text NOT NULL,
	`agent_type` text,
	`schedule_type` text NOT NULL,
	`cron_expression` text,
	`run_at` text,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`last_run_at` text,
	`next_run_at` text,
	`last_status` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_scheduled_jobs_next` ON `scheduled_jobs` (`enabled`,`next_run_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `social_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`account_identifier` text,
	`username` text,
	`display_name` text,
	`connection_type` text DEFAULT 'not_configured' NOT NULL,
	`secret_ref` text,
	`granted_permissions_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'not_configured' NOT NULL,
	`last_verified_at` text,
	`auth_expires_at` text,
	`supported_operations_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_social_accounts_platform` ON `social_accounts` (`platform`);--> statement-breakpoint
CREATE TABLE `social_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text,
	`platform` text NOT NULL,
	`handle` text NOT NULL,
	`profile_url` text NOT NULL,
	`followers_count` integer,
	`posts_count` integer,
	`bio_text` text,
	`last_post_at` text,
	`is_active` integer,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_social_profiles_platform_handle` ON `social_profiles` (`platform`,`handle`);--> statement-breakpoint
CREATE INDEX `idx_social_profiles_business` ON `social_profiles` (`business_id`);--> statement-breakpoint
CREATE TABLE `task_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`attempt_number` integer NOT NULL,
	`worker_id` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`completed_at` text,
	`error_message` text,
	FOREIGN KEY (`task_id`) REFERENCES `task_queue`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_task_attempts_task` ON `task_attempts` (`task_id`);--> statement-breakpoint
CREATE TABLE `task_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`task_type` text NOT NULL,
	`assigned_agent` text,
	`priority` integer DEFAULT 50 NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	`scheduled_for` text,
	`started_at` text,
	`completed_at` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`max_retries` integer DEFAULT 3 NOT NULL,
	`timeout_ms` integer DEFAULT 60000 NOT NULL,
	`idempotency_key` text,
	`result_json` text,
	`error_message` text,
	`parent_task_id` text,
	`lease_owner` text,
	`lease_expires_at` text,
	`heartbeat_at` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_task_queue_status_priority` ON `task_queue` (`status`,`priority`,`scheduled_for`);--> statement-breakpoint
CREATE INDEX `idx_task_queue_lease` ON `task_queue` (`status`,`lease_expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_task_queue_idempotency` ON `task_queue` (`idempotency_key`);--> statement-breakpoint
CREATE TABLE `website_audits` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`url` text NOT NULL,
	`audit_engine` text NOT NULL,
	`status` text NOT NULL,
	`http_status` integer,
	`is_reachable` integer DEFAULT false NOT NULL,
	`has_https` integer DEFAULT false NOT NULL,
	`has_mobile_viewport` integer,
	`responsive_indicator` integer,
	`page_title` text,
	`meta_description` text,
	`broken_internal_links_count` integer DEFAULT 0 NOT NULL,
	`checked_internal_links_count` integer DEFAULT 0 NOT NULL,
	`has_contact_info` integer DEFAULT false NOT NULL,
	`has_booking_indicator` integer DEFAULT false NOT NULL,
	`accessibility_score` integer,
	`performance_load_ms` integer,
	`findings_json` text DEFAULT '[]' NOT NULL,
	`screenshot_path` text,
	`audited_at` text NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_website_audits_business` ON `website_audits` (`business_id`);--> statement-breakpoint
CREATE INDEX `idx_website_audits_date` ON `website_audits` (`audited_at`);