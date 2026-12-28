CREATE TABLE `account_reconciliations` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`account_id` text NOT NULL,
	`checked_on` text NOT NULL,
	`recorded_balance` integer NOT NULL,
	`actual_balance` integer NOT NULL,
	`difference` integer NOT NULL,
	`adjustment_event_id` text,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`operation_id` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`adjustment_event_id`) REFERENCES `financial_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_reconciliations_checked_on_check" CHECK("account_reconciliations"."checked_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "account_reconciliations_difference_check" CHECK("account_reconciliations"."difference" = "account_reconciliations"."actual_balance" - "account_reconciliations"."recorded_balance")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_reconciliations_operation_unique` ON `account_reconciliations` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `account_reconciliations_account_idx` ON `account_reconciliations` (`household_id`,`account_id`,`checked_on`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`owner_user_id` text,
	`opening_balance` integer DEFAULT 0 NOT NULL,
	`opening_date` text NOT NULL,
	`cached_balance` integer DEFAULT 0 NOT NULL,
	`last_checked_at` text,
	`status` text DEFAULT 'active' NOT NULL,
	`archived_at` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "accounts_type_check" CHECK("accounts"."type" IN ('bank', 'ewallet', 'cash', 'pocket')),
	CONSTRAINT "accounts_status_check" CHECK("accounts"."status" IN ('active', 'archived')),
	CONSTRAINT "accounts_opening_balance_check" CHECK("accounts"."opening_balance" BETWEEN 0 AND 999999999999),
	CONSTRAINT "accounts_opening_date_check" CHECK("accounts"."opening_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "accounts_cached_balance_check" CHECK("accounts"."cached_balance" BETWEEN -9007199254740991 AND 9007199254740991),
	CONSTRAINT "accounts_revision_check" CHECK("accounts"."revision" >= 1)
);
--> statement-breakpoint
CREATE INDEX `accounts_household_status_idx` ON `accounts` (`household_id`,`status`);--> statement-breakpoint
CREATE INDEX `accounts_household_type_idx` ON `accounts` (`household_id`,`type`);--> statement-breakpoint
CREATE TABLE `asset_valuations` (
	`id` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`household_id` text NOT NULL,
	`value` integer NOT NULL,
	`valued_on` text NOT NULL,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "asset_valuations_value_check" CHECK("asset_valuations"."value" BETWEEN 0 AND 999999999999),
	CONSTRAINT "asset_valuations_valued_on_check" CHECK("asset_valuations"."valued_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE INDEX `asset_valuations_asset_idx` ON `asset_valuations` (`household_id`,`asset_id`,`valued_on`,`created_at`);--> statement-breakpoint
CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`category` text NOT NULL,
	`owner_user_id` text,
	`note` text,
	`status` text DEFAULT 'active' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "assets_status_check" CHECK("assets"."status" IN ('active', 'archived')),
	CONSTRAINT "assets_revision_check" CHECK("assets"."revision" >= 1)
);
--> statement-breakpoint
CREATE INDEX `assets_household_status_idx` ON `assets` (`household_id`,`status`);--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`before_json` text,
	`after_json` text,
	`created_at` text NOT NULL,
	`operation_id` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_events_household_created_idx` ON `audit_events` (`household_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_events_entity_idx` ON `audit_events` (`household_id`,`entity_type`,`entity_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_events_operation_idx` ON `audit_events` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE TABLE `budget_items` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`period_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`owner_user_id` text,
	`planned_amount` integer NOT NULL,
	`note` text,
	`mode` text,
	`pocket_account_id` text,
	`goal_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`report_revision` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pocket_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "budget_items_kind_check" CHECK("budget_items"."kind" IN ('expense', 'allowance', 'goal_deposit')),
	CONSTRAINT "budget_items_planned_amount_check" CHECK("budget_items"."planned_amount" BETWEEN 1 AND 999999999999),
	CONSTRAINT "budget_items_mode_shape_check" CHECK((
        ("budget_items"."kind" = 'goal_deposit' AND "budget_items"."mode" IS NULL AND "budget_items"."goal_id" IS NOT NULL AND "budget_items"."pocket_account_id" IS NULL)
        OR
        ("budget_items"."kind" IN ('expense', 'allowance') AND "budget_items"."mode" IN ('detail', 'summary_total', 'summary_pocket')
          AND "budget_items"."goal_id" IS NULL
          AND (("budget_items"."mode" = 'summary_pocket' AND "budget_items"."pocket_account_id" IS NOT NULL)
            OR ("budget_items"."mode" <> 'summary_pocket' AND "budget_items"."pocket_account_id" IS NULL)))
      )),
	CONSTRAINT "budget_items_revision_check" CHECK("budget_items"."revision" >= 1),
	CONSTRAINT "budget_items_report_revision_check" CHECK("budget_items"."report_revision" >= 0)
);
--> statement-breakpoint
CREATE INDEX `budget_items_household_period_idx` ON `budget_items` (`household_id`,`period_id`);--> statement-breakpoint
CREATE INDEX `budget_items_household_goal_idx` ON `budget_items` (`household_id`,`goal_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `budget_items_one_pocket_per_period` ON `budget_items` (`period_id`,`pocket_account_id`) WHERE "budget_items"."pocket_account_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `budget_periods` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`month` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`closed_at` text,
	`closed_by` text,
	`close_completeness` text,
	`reopen_count` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "budget_periods_month_check" CHECK("budget_periods"."month" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(month, 6, 2) BETWEEN '01' AND '12'),
	CONSTRAINT "budget_periods_status_check" CHECK("budget_periods"."status" IN ('draft', 'active', 'closed')),
	CONSTRAINT "budget_periods_close_completeness_check" CHECK("budget_periods"."close_completeness" IS NULL OR "budget_periods"."close_completeness" IN ('complete', 'incomplete')),
	CONSTRAINT "budget_periods_reopen_count_check" CHECK("budget_periods"."reopen_count" >= 0),
	CONSTRAINT "budget_periods_revision_check" CHECK("budget_periods"."revision" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `budget_periods_household_month_unique` ON `budget_periods` (`household_id`,`month`);--> statement-breakpoint
CREATE INDEX `budget_periods_household_status_idx` ON `budget_periods` (`household_id`,`status`);--> statement-breakpoint
CREATE TABLE `budget_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`item_id` text NOT NULL,
	`before_amount` integer NOT NULL,
	`after_amount` integer NOT NULL,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`operation_id` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `budget_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "budget_revisions_before_amount_check" CHECK("budget_revisions"."before_amount" BETWEEN 1 AND 999999999999),
	CONSTRAINT "budget_revisions_after_amount_check" CHECK("budget_revisions"."after_amount" BETWEEN 1 AND 999999999999)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `budget_revisions_operation_unique` ON `budget_revisions` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `budget_revisions_item_idx` ON `budget_revisions` (`household_id`,`item_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `change_log` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`household_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`revision` integer NOT NULL,
	`deleted` integer DEFAULT 0 NOT NULL,
	`changed_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "change_log_deleted_check" CHECK("change_log"."deleted" IN (0, 1)),
	CONSTRAINT "change_log_revision_check" CHECK("change_log"."revision" >= 0)
);
--> statement-breakpoint
CREATE INDEX `change_log_household_seq_idx` ON `change_log` (`household_id`,`seq`);--> statement-breakpoint
CREATE INDEX `change_log_entity_idx` ON `change_log` (`household_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `event_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`household_id` text NOT NULL,
	`account_id` text,
	`asset_id` text,
	`liability_id` text,
	`delta_amount` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `financial_events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`liability_id`) REFERENCES `liabilities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "event_entries_delta_amount_check" CHECK("event_entries"."delta_amount" BETWEEN -999999999999 AND 999999999999 AND "event_entries"."delta_amount" <> 0),
	CONSTRAINT "event_entries_single_target_check" CHECK(((CASE WHEN "event_entries"."account_id" IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN "event_entries"."asset_id" IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN "event_entries"."liability_id" IS NOT NULL THEN 1 ELSE 0 END)) = 1)
);
--> statement-breakpoint
CREATE INDEX `event_entries_event_idx` ON `event_entries` (`event_id`);--> statement-breakpoint
CREATE INDEX `event_entries_account_idx` ON `event_entries` (`household_id`,`account_id`);--> statement-breakpoint
CREATE INDEX `event_entries_asset_idx` ON `event_entries` (`household_id`,`asset_id`);--> statement-breakpoint
CREATE INDEX `event_entries_liability_idx` ON `event_entries` (`household_id`,`liability_id`);--> statement-breakpoint
CREATE TABLE `financial_events` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`period_id` text,
	`kind` text NOT NULL,
	`occurred_on` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`note` text,
	`budget_item_id` text,
	`refund_of_event_id` text,
	`goal_id` text,
	`status` text DEFAULT 'posted' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`operation_id` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`budget_item_id`) REFERENCES `budget_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`refund_of_event_id`) REFERENCES `financial_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "financial_events_kind_check" CHECK("financial_events"."kind" IN ('income', 'expense', 'transfer', 'refund', 'adjustment', 'asset_purchase', 'liability_borrow', 'liability_payment', 'goal_use')),
	CONSTRAINT "financial_events_status_check" CHECK("financial_events"."status" IN ('posted', 'scheduled', 'void')),
	CONSTRAINT "financial_events_occurred_on_check" CHECK("financial_events"."occurred_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "financial_events_revision_check" CHECK("financial_events"."revision" >= 1),
	CONSTRAINT "financial_events_description_length_check" CHECK(length("financial_events"."description") <= 500),
	CONSTRAINT "financial_events_note_length_check" CHECK("financial_events"."note" IS NULL OR length("financial_events"."note") <= 500),
	CONSTRAINT "financial_events_refund_shape_check" CHECK("financial_events"."kind" = 'refund' OR "financial_events"."refund_of_event_id" IS NULL),
	CONSTRAINT "financial_events_refund_self_check" CHECK("financial_events"."refund_of_event_id" IS NULL OR "financial_events"."refund_of_event_id" <> "financial_events"."id"),
	CONSTRAINT "financial_events_goal_use_shape_check" CHECK("financial_events"."kind" <> 'goal_use' OR "financial_events"."goal_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `financial_events_operation_unique` ON `financial_events` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `financial_events_period_idx` ON `financial_events` (`household_id`,`period_id`,`kind`,`status`);--> statement-breakpoint
CREATE INDEX `financial_events_item_idx` ON `financial_events` (`household_id`,`budget_item_id`,`status`,`occurred_on`);--> statement-breakpoint
CREATE INDEX `financial_events_date_idx` ON `financial_events` (`household_id`,`occurred_on`);--> statement-breakpoint
CREATE INDEX `financial_events_goal_idx` ON `financial_events` (`household_id`,`goal_id`);--> statement-breakpoint
CREATE INDEX `financial_events_refund_idx` ON `financial_events` (`household_id`,`refund_of_event_id`);--> statement-breakpoint
CREATE TABLE `funding_records` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`period_id` text NOT NULL,
	`item_id` text NOT NULL,
	`amount` integer NOT NULL,
	`source_type` text NOT NULL,
	`source_account_id` text,
	`source_event_id` text,
	`occurred_on` text NOT NULL,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`operation_id` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `budget_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_event_id`) REFERENCES `financial_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "funding_records_amount_check" CHECK("funding_records"."amount" BETWEEN 1 AND 999999999999),
	CONSTRAINT "funding_records_source_type_check" CHECK("funding_records"."source_type" IN ('account_transfer', 'new_income', 'external_unreconciled')),
	CONSTRAINT "funding_records_source_shape_check" CHECK(("funding_records"."source_type" <> 'account_transfer' OR "funding_records"."source_account_id" IS NOT NULL)
        AND ("funding_records"."source_type" <> 'external_unreconciled' OR "funding_records"."source_account_id" IS NULL)),
	CONSTRAINT "funding_records_occurred_on_check" CHECK("funding_records"."occurred_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `funding_records_operation_unique` ON `funding_records` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `funding_records_item_idx` ON `funding_records` (`household_id`,`item_id`);--> statement-breakpoint
CREATE INDEX `funding_records_period_idx` ON `funding_records` (`household_id`,`period_id`);--> statement-breakpoint
CREATE TABLE `goal_allocation_events` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`goal_id` text NOT NULL,
	`allocation_id` text NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount` integer NOT NULL,
	`event_id` text,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`allocation_id`) REFERENCES `goal_allocations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`event_id`) REFERENCES `financial_events`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "goal_allocation_events_amount_check" CHECK("goal_allocation_events"."amount" BETWEEN 1 AND 999999999999),
	CONSTRAINT "goal_allocation_events_kind_check" CHECK("goal_allocation_events"."kind" IN ('allocate', 'release', 'use', 'transfer_in', 'transfer_out')),
	CONSTRAINT "goal_allocation_events_use_shape_check" CHECK("goal_allocation_events"."kind" <> 'use' OR "goal_allocation_events"."event_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `goal_allocation_events_goal_idx` ON `goal_allocation_events` (`household_id`,`goal_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `goal_allocation_events_allocation_idx` ON `goal_allocation_events` (`household_id`,`allocation_id`);--> statement-breakpoint
CREATE TABLE `goal_allocations` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`goal_id` text NOT NULL,
	`account_id` text NOT NULL,
	`amount` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`released_at` text,
	`operation_id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "goal_allocations_amount_check" CHECK("goal_allocations"."amount" BETWEEN 1 AND 999999999999),
	CONSTRAINT "goal_allocations_status_check" CHECK("goal_allocations"."status" IN ('active', 'released', 'used')),
	CONSTRAINT "goal_allocations_released_at_check" CHECK(("goal_allocations"."status" = 'active' AND "goal_allocations"."released_at" IS NULL) OR ("goal_allocations"."status" <> 'active' AND "goal_allocations"."released_at" IS NOT NULL)),
	CONSTRAINT "goal_allocations_revision_check" CHECK("goal_allocations"."revision" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `goal_allocations_operation_unique` ON `goal_allocations` (`household_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `goal_allocations_goal_idx` ON `goal_allocations` (`household_id`,`goal_id`,`status`);--> statement-breakpoint
CREATE INDEX `goal_allocations_account_idx` ON `goal_allocations` (`household_id`,`account_id`,`status`);--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`target_amount` integer,
	`target_date` text,
	`owner_user_id` text,
	`note` text,
	`status` text DEFAULT 'active' NOT NULL,
	`completed_at` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "goals_target_amount_check" CHECK("goals"."target_amount" IS NULL OR ("goals"."target_amount" BETWEEN 1 AND 999999999999)),
	CONSTRAINT "goals_target_date_check" CHECK("goals"."target_date" IS NULL OR "goals"."target_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "goals_status_check" CHECK("goals"."status" IN ('active', 'completed', 'archived')),
	CONSTRAINT "goals_revision_check" CHECK("goals"."revision" >= 1)
);
--> statement-breakpoint
CREATE INDEX `goals_household_status_idx` ON `goals` (`household_id`,`status`);--> statement-breakpoint
CREATE TABLE `household_members` (
	`household_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`joined_at` text NOT NULL,
	`left_at` text,
	PRIMARY KEY(`household_id`, `user_id`),
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "household_members_role_check" CHECK("household_members"."role" IN ('owner', 'member')),
	CONSTRAINT "household_members_status_check" CHECK("household_members"."status" IN ('active', 'left', 'removed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `household_members_one_active_per_user` ON `household_members` (`user_id`) WHERE "household_members"."status" = 'active';--> statement-breakpoint
CREATE INDEX `household_members_household_status_idx` ON `household_members` (`household_id`,`status`);--> statement-breakpoint
CREATE TABLE `households` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`timezone` text DEFAULT 'Asia/Jakarta' NOT NULL,
	`currency` text DEFAULT 'IDR' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "households_currency_check" CHECK("households"."currency" = 'IDR')
);
--> statement-breakpoint
CREATE INDEX `households_created_by_idx` ON `households` (`created_by`);--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`email` text,
	`created_by` text NOT NULL,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`accepted_by` text,
	`revoked_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_token_hash_unique` ON `invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invitations_household_idx` ON `invitations` (`household_id`);--> statement-breakpoint
CREATE TABLE `liabilities` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`status` text DEFAULT 'active' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "liabilities_status_check" CHECK("liabilities"."status" IN ('active', 'archived')),
	CONSTRAINT "liabilities_revision_check" CHECK("liabilities"."revision" >= 1)
);
--> statement-breakpoint
CREATE INDEX `liabilities_household_status_idx` ON `liabilities` (`household_id`,`status`);--> statement-breakpoint
CREATE TABLE `liability_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`liability_id` text NOT NULL,
	`household_id` text NOT NULL,
	`balance` integer NOT NULL,
	`valued_on` text NOT NULL,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`liability_id`) REFERENCES `liabilities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "liability_snapshots_balance_check" CHECK("liability_snapshots"."balance" BETWEEN 0 AND 999999999999),
	CONSTRAINT "liability_snapshots_valued_on_check" CHECK("liability_snapshots"."valued_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE INDEX `liability_snapshots_liability_idx` ON `liability_snapshots` (`household_id`,`liability_id`,`valued_on`,`created_at`);--> statement-breakpoint
CREATE TABLE `monthly_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`period_id` text NOT NULL,
	`checklist_json` text DEFAULT '{}' NOT NULL,
	`note` text,
	`completeness` real,
	`created_by` text NOT NULL,
	`updated_at` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "monthly_reviews_completeness_check" CHECK("monthly_reviews"."completeness" IS NULL OR ("monthly_reviews"."completeness" >= 0 AND "monthly_reviews"."completeness" <= 1)),
	CONSTRAINT "monthly_reviews_revision_check" CHECK("monthly_reviews"."revision" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `monthly_reviews_period_unique` ON `monthly_reviews` (`period_id`);--> statement-breakpoint
CREATE INDEX `monthly_reviews_household_idx` ON `monthly_reviews` (`household_id`,`period_id`);--> statement-breakpoint
CREATE TABLE `review_acknowledgements` (
	`period_id` text NOT NULL,
	`user_id` text NOT NULL,
	`review_revision` integer NOT NULL,
	`acknowledged_at` text NOT NULL,
	PRIMARY KEY(`period_id`, `user_id`),
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "review_acknowledgements_revision_check" CHECK("review_acknowledgements"."review_revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`revoked_at` text,
	`ua_hash` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expires_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `summary_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`period_id` text NOT NULL,
	`item_id` text NOT NULL,
	`method` text NOT NULL,
	`reported_total` integer,
	`reported_remaining` integer,
	`condition_date` text NOT NULL,
	`note` text,
	`status` text NOT NULL,
	`computed_realization` integer NOT NULL,
	`applied_account_delta` integer DEFAULT 0 NOT NULL,
	`base_report_id` text,
	`revision` integer NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`superseded_at` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `budget_periods`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `budget_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`base_report_id`) REFERENCES `summary_reports`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "summary_reports_method_check" CHECK("summary_reports"."method" IN ('total', 'pocket')),
	CONSTRAINT "summary_reports_status_check" CHECK("summary_reports"."status" IN ('active', 'superseded', 'needs_review')),
	CONSTRAINT "summary_reports_totals_check" CHECK(("summary_reports"."reported_total" IS NULL OR "summary_reports"."reported_total" BETWEEN 0 AND 999999999999)
        AND ("summary_reports"."reported_remaining" IS NULL OR "summary_reports"."reported_remaining" BETWEEN 0 AND 999999999999)),
	CONSTRAINT "summary_reports_method_shape_check" CHECK((
        ("summary_reports"."method" = 'total' AND "summary_reports"."reported_total" IS NOT NULL AND "summary_reports"."reported_remaining" IS NULL AND "summary_reports"."applied_account_delta" = 0)
        OR
        ("summary_reports"."method" = 'pocket' AND "summary_reports"."reported_total" IS NULL AND "summary_reports"."reported_remaining" IS NOT NULL)
      )),
	CONSTRAINT "summary_reports_realization_check" CHECK("summary_reports"."computed_realization" BETWEEN 0 AND 999999999999),
	CONSTRAINT "summary_reports_applied_delta_check" CHECK("summary_reports"."applied_account_delta" BETWEEN -999999999999 AND 999999999999),
	CONSTRAINT "summary_reports_revision_check" CHECK("summary_reports"."revision" >= 1),
	CONSTRAINT "summary_reports_condition_date_check" CHECK("summary_reports"."condition_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `summary_reports_item_revision_unique` ON `summary_reports` (`item_id`,`revision`);--> statement-breakpoint
CREATE UNIQUE INDEX `summary_reports_one_current_per_item` ON `summary_reports` (`item_id`) WHERE "summary_reports"."status" IN ('active', 'needs_review');--> statement-breakpoint
CREATE INDEX `summary_reports_item_status_idx` ON `summary_reports` (`household_id`,`item_id`,`status`);--> statement-breakpoint
CREATE INDEX `summary_reports_period_idx` ON `summary_reports` (`household_id`,`period_id`);--> statement-breakpoint
CREATE TABLE `sync_operations` (
	`household_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`user_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text,
	`result_revision` integer,
	`response_json` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`household_id`, `operation_id`),
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sync_operations_result_revision_check" CHECK("sync_operations"."result_revision" IS NULL OR "sync_operations"."result_revision" >= 0)
);
--> statement-breakpoint
CREATE INDEX `sync_operations_household_created_idx` ON `sync_operations` (`household_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`oidc_issuer` text NOT NULL,
	`oidc_sub` text NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`avatar_url` text,
	`locale` text DEFAULT 'id' NOT NULL,
	`theme` text DEFAULT 'system' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	CONSTRAINT "users_theme_check" CHECK("users"."theme" IN ('light', 'dark', 'system'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_oidc_identity_unique` ON `users` (`oidc_issuer`,`oidc_sub`);--> statement-breakpoint
CREATE INDEX `users_email_idx` ON `users` (`email`);--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Invariant triggers (defense in depth; services also guard inside batch())
-- ---------------------------------------------------------------------------

-- AC-17: active goal allocations on an account can never exceed cached_balance.
CREATE TRIGGER `goal_allocations_capacity_insert`
BEFORE INSERT ON `goal_allocations`
FOR EACH ROW
WHEN NEW.`status` = 'active'
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_BALANCE')
  WHERE (
    COALESCE((
      SELECT SUM(`amount`) FROM `goal_allocations`
      WHERE `household_id` = NEW.`household_id`
        AND `account_id` = NEW.`account_id`
        AND `status` = 'active'
    ), 0) + NEW.`amount`
  ) > COALESCE((
    SELECT `cached_balance` FROM `accounts`
    WHERE `id` = NEW.`account_id`
      AND `household_id` = NEW.`household_id`
      AND `status` = 'active'
  ), -1);
END;
--> statement-breakpoint
CREATE TRIGGER `goal_allocations_capacity_update`
BEFORE UPDATE OF `status`, `amount`, `account_id`, `household_id` ON `goal_allocations`
FOR EACH ROW
WHEN NEW.`status` = 'active'
  AND (
    OLD.`status` <> 'active'
    OR NEW.`amount` > OLD.`amount`
    OR NEW.`account_id` <> OLD.`account_id`
    OR NEW.`household_id` <> OLD.`household_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_BALANCE')
  WHERE (
    COALESCE((
      SELECT SUM(`amount`) FROM `goal_allocations`
      WHERE `household_id` = NEW.`household_id`
        AND `account_id` = NEW.`account_id`
        AND `status` = 'active'
        AND `id` <> NEW.`id`
    ), 0) + NEW.`amount`
  ) > COALESCE((
    SELECT `cached_balance` FROM `accounts`
    WHERE `id` = NEW.`account_id`
      AND `household_id` = NEW.`household_id`
      AND `status` = 'active'
  ), -1);
END;
--> statement-breakpoint
-- PRD §10.5: a pocket account linked to a summary_pocket item in a period
-- cannot receive detail spending entries in that same period.
CREATE TRIGGER `event_entries_pocket_isolation_insert`
BEFORE INSERT ON `event_entries`
FOR EACH ROW
WHEN NEW.`account_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'MODE_LOCKED')
  WHERE EXISTS (
    SELECT 1
    FROM `financial_events` fe
    JOIN `budget_periods` bp
      ON bp.`household_id` = fe.`household_id`
     AND bp.`month` = substr(fe.`occurred_on`, 1, 7)
    JOIN `budget_items` bi
      ON bi.`household_id` = fe.`household_id`
     AND bi.`period_id` = bp.`id`
    WHERE fe.`id` = NEW.`event_id`
      AND fe.`household_id` = NEW.`household_id`
      AND fe.`kind` IN ('expense', 'goal_use', 'asset_purchase', 'liability_payment')
      AND fe.`status` = 'posted'
      AND bi.`mode` = 'summary_pocket'
      AND bi.`pocket_account_id` = NEW.`account_id`
  );
END;
--> statement-breakpoint
-- MVP: at most two active members per household (transaction checks also apply).
CREATE TRIGGER `household_members_max_two_insert`
BEFORE INSERT ON `household_members`
FOR EACH ROW
WHEN NEW.`status` = 'active'
BEGIN
  SELECT RAISE(ABORT, 'HOUSEHOLD_FULL')
  WHERE (
    SELECT COUNT(*) FROM `household_members`
    WHERE `household_id` = NEW.`household_id`
      AND `status` = 'active'
  ) >= 2;
END;
--> statement-breakpoint
CREATE TRIGGER `household_members_max_two_update`
BEFORE UPDATE OF `status`, `household_id` ON `household_members`
FOR EACH ROW
WHEN NEW.`status` = 'active'
  AND (OLD.`status` <> 'active' OR OLD.`household_id` <> NEW.`household_id`)
BEGIN
  SELECT RAISE(ABORT, 'HOUSEHOLD_FULL')
  WHERE (
    SELECT COUNT(*) FROM `household_members`
    WHERE `household_id` = NEW.`household_id`
      AND `status` = 'active'
  ) >= 2;
END;
