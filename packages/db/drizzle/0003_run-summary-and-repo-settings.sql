CREATE TABLE `repo_settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`settings` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repo_settings_repo_id_unique` ON `repo_settings` (`repo_id`);--> statement-breakpoint
ALTER TABLE `runs` ADD `usage_by_step` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `total` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `passed` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `real_bugs` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `attention` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `outcome` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `spec_source` text;--> statement-breakpoint
-- Backfill the new summary columns for runs that finished before this migration.
UPDATE `runs` SET
  `total` = (SELECT COUNT(*) FROM `results` WHERE `results`.`run_id` = `runs`.`id`),
  `passed` = (SELECT COUNT(*) FROM `results` WHERE `results`.`run_id` = `runs`.`id` AND `status` = 'pass'),
  `real_bugs` = (SELECT COUNT(*) FROM `results` WHERE `results`.`run_id` = `runs`.`id` AND `status` = 'fail' AND `verdict` = 'real_bug'),
  `attention` = (SELECT COUNT(*) FROM `results` WHERE `results`.`run_id` = `runs`.`id` AND `status` = 'fail' AND COALESCE(`verdict`, '') != 'real_bug')
WHERE `status` = 'finished';--> statement-breakpoint
UPDATE `runs` SET `outcome` = CASE WHEN `real_bugs` > 0 THEN 'real_bug' WHEN `attention` > 0 THEN 'attention' ELSE 'passed' END
WHERE `status` = 'finished';
