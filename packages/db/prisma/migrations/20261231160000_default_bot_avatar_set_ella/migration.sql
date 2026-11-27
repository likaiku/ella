-- New bots wear the built-in Ella set; the account default follows it.
ALTER TABLE "user" ALTER COLUMN "botAvatarSet" SET DEFAULT 'ella';

-- Accounts still on the old default move with it. "Original" stays selectable in Bot style.
UPDATE "user" SET "botAvatarSet" = 'ella' WHERE "botAvatarSet" = 'organic';

-- Unpinned bots follow their owner's default, as a Bot style change does.
UPDATE "bots" SET "avatarSet" = 'ella' WHERE "avatarSet" = 'organic' AND "avatarSetPinned" = false;