CREATE TABLE match_rooms (code TEXT PRIMARY KEY, host TEXT NOT NULL, name TEXT NOT NULL, location TEXT NOT NULL, expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE match_guests (code TEXT NOT NULL, id TEXT NOT NULL, slot INTEGER NOT NULL, name TEXT NOT NULL, location TEXT NOT NULL, offer TEXT NOT NULL, answer TEXT, expires INTEGER NOT NULL, PRIMARY KEY (code, id), UNIQUE (code, slot));
