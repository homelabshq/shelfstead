CREATE TABLE `websites` (
	`task_id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`is_running` integer DEFAULT false NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`error` text,
	`created_at` integer NOT NULL
);
