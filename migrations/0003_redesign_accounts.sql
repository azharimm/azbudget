-- Phase R2: Redesign accounts model
-- Types become: bank, investment, cash, ewallet.
-- Dedicated pocket becomes an explicit flag (is_dedicated_pocket = 0 | 1, not allowed on investment).
-- Provider metadata (provider_id, provider_name) is stored on each account.

PRAGMA foreign_keys = OFF;--> statement-breakpoint

DROP TRIGGER IF EXISTS `goal_allocations_capacity_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `goal_allocations_capacity_update`;--> statement-breakpoint

CREATE TABLE `accounts_new` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`provider_id` text,
	`provider_name` text,
	`is_dedicated_pocket` integer DEFAULT 0 NOT NULL,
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
	CONSTRAINT "accounts_type_check" CHECK("accounts_new"."type" IN ('bank', 'investment', 'cash', 'ewallet')),
	CONSTRAINT "accounts_dedicated_pocket_check" CHECK("accounts_new"."is_dedicated_pocket" IN (0, 1)),
	CONSTRAINT "accounts_dedicated_pocket_type_check" CHECK("accounts_new"."is_dedicated_pocket" = 0 OR "accounts_new"."type" <> 'investment'),
	CONSTRAINT "accounts_status_check" CHECK("accounts_new"."status" IN ('active', 'archived')),
	CONSTRAINT "accounts_opening_balance_check" CHECK("accounts_new"."opening_balance" BETWEEN 0 AND 999999999999),
	CONSTRAINT "accounts_opening_date_check" CHECK("accounts_new"."opening_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "accounts_cached_balance_check" CHECK("accounts_new"."cached_balance" BETWEEN -9007199254740991 AND 9007199254740991),
	CONSTRAINT "accounts_revision_check" CHECK("accounts_new"."revision" >= 1)
);--> statement-breakpoint

INSERT INTO `accounts_new` (
	`id`, `household_id`, `name`, `type`, `provider_id`, `provider_name`, `is_dedicated_pocket`,
	`owner_user_id`, `opening_balance`, `opening_date`, `cached_balance`, `last_checked_at`,
	`status`, `archived_at`, `sort_order`, `revision`, `created_at`, `updated_at`
)
SELECT
	`id`,
	`household_id`,
	`name`,
	CASE WHEN `type` = 'pocket' THEN 'bank' ELSE `type` END,
	NULL,
	NULL,
	CASE WHEN `type` = 'pocket' THEN 1 ELSE 0 END,
	`owner_user_id`,
	`opening_balance`,
	`opening_date`,
	`cached_balance`,
	`last_checked_at`,
	`status`,
	`archived_at`,
	`sort_order`,
	`revision`,
	`created_at`,
	`updated_at`
FROM `accounts`;--> statement-breakpoint

DROP TABLE `accounts`;--> statement-breakpoint
ALTER TABLE `accounts_new` RENAME TO `accounts`;--> statement-breakpoint

CREATE INDEX `accounts_household_status_idx` ON `accounts` (`household_id`,`status`);--> statement-breakpoint
CREATE INDEX `accounts_household_type_idx` ON `accounts` (`household_id`,`type`);--> statement-breakpoint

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
END;--> statement-breakpoint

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
END;--> statement-breakpoint

PRAGMA foreign_keys = ON;
