ALTER TABLE `usage_events` ADD `api_key_id` text;--> statement-breakpoint
ALTER TABLE `usage_events` ADD `price_in` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `usage_events` ADD `price_out` real DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `usage_at_idx` ON `usage_events` (`at`);--> statement-breakpoint
-- Usage from before pricing existed is priced at the launch prices ($0.15 in / $0.50 out per 1M tokens).
UPDATE `usage_events` SET `price_in` = 0.15, `price_out` = 0.5;--> statement-breakpoint
INSERT OR IGNORE INTO `settings` (`key`, `value`) VALUES ('pricing', '{"currency":"USD","inputPerMTok":0.15,"outputPerMTok":0.5}');
