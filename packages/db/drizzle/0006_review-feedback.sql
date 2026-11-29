ALTER TABLE `findings` ADD `kind` text;--> statement-breakpoint
ALTER TABLE `findings` ADD `comment_id` integer;--> statement-breakpoint
ALTER TABLE `findings` ADD `thumbs_up` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `findings` ADD `thumbs_down` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `findings` ADD `addressed` integer;