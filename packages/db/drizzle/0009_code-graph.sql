CREATE TABLE `graph_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`path` text NOT NULL,
	`language` text NOT NULL,
	`content_hash` text NOT NULL,
	`indexed_commit` text NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `graph_files_repo_path` ON `graph_files` (`repo_id`,`path`);--> statement-breakpoint
CREATE TABLE `graph_imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`from_path` text NOT NULL,
	`to_path` text,
	`to_package` text,
	`names` text NOT NULL,
	`indexer` text NOT NULL,
	`indexer_version` text NOT NULL,
	`confidence` text NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `graph_imports_repo_to` ON `graph_imports` (`repo_id`,`to_path`);--> statement-breakpoint
CREATE INDEX `graph_imports_repo_from` ON `graph_imports` (`repo_id`,`from_path`);--> statement-breakpoint
CREATE TABLE `graph_index_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`commit_sha` text NOT NULL,
	`indexer` text NOT NULL,
	`indexer_version` text NOT NULL,
	`mode` text NOT NULL,
	`files` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `graph_index_runs_repo_created` ON `graph_index_runs` (`repo_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `graph_refs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`path` text NOT NULL,
	`start_line` integer NOT NULL,
	`start_col` integer NOT NULL,
	`end_line` integer NOT NULL,
	`end_col` integer NOT NULL,
	`name` text NOT NULL,
	`target_symbol_id` text,
	`enclosing_symbol_id` text,
	`kind` text NOT NULL,
	`indexer` text NOT NULL,
	`indexer_version` text NOT NULL,
	`confidence` text NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `graph_refs_repo_target` ON `graph_refs` (`repo_id`,`target_symbol_id`);--> statement-breakpoint
CREATE INDEX `graph_refs_repo_name` ON `graph_refs` (`repo_id`,`name`);--> statement-breakpoint
CREATE INDEX `graph_refs_repo_path` ON `graph_refs` (`repo_id`,`path`);--> statement-breakpoint
CREATE TABLE `graph_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`path` text NOT NULL,
	`route` text NOT NULL,
	`via` text NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `graph_routes_repo_path` ON `graph_routes` (`repo_id`,`path`);--> statement-breakpoint
CREATE TABLE `graph_symbols` (
	`repo_id` integer NOT NULL,
	`id` text NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`qualified_name` text NOT NULL,
	`kind` text NOT NULL,
	`exported` integer NOT NULL,
	`signature` text,
	`start_line` integer NOT NULL,
	`start_col` integer NOT NULL,
	`end_line` integer NOT NULL,
	`end_col` integer NOT NULL,
	`indexer` text NOT NULL,
	`indexer_version` text NOT NULL,
	`confidence` text NOT NULL,
	PRIMARY KEY(`repo_id`, `id`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `graph_symbols_repo_name` ON `graph_symbols` (`repo_id`,`name`);--> statement-breakpoint
CREATE INDEX `graph_symbols_repo_path` ON `graph_symbols` (`repo_id`,`path`);