ALTER TABLE match_rooms ADD COLUMN mode TEXT NOT NULL DEFAULT 'p2p';
--> statement-breakpoint
ALTER TABLE match_rooms ADD COLUMN map TEXT NOT NULL DEFAULT 'cqb';
--> statement-breakpoint
ALTER TABLE match_rooms ADD COLUMN seed TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE match_relay (code TEXT NOT NULL, slot INTEGER NOT NULL, pose TEXT NOT NULL, latency INTEGER, PRIMARY KEY (code, slot));
