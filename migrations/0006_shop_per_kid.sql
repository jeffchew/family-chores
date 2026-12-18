-- Additive only (ADR 0004). The shop open/closed switch becomes one switch per kid (ADR 0011).
-- Why: the owner wants to close the shop for one kid, for example as a consequence, without
-- closing it for the other. The store-wide app_meta key 'shop_enabled' from migration 0005
-- cannot say that, so the switch moves onto the kid's own row.
-- 1 means the kid can see the shop open, 0 means it is closed for that kid. Parents ignore it.
-- Every existing and new person starts open, which matches how production behaves today.
ALTER TABLE users ADD COLUMN shop_open INTEGER NOT NULL DEFAULT 1 CHECK (shop_open IN (0, 1));

-- Keep the old behaviour if the store-wide switch was ever closed: close every kid's shop too.
-- (Production has it open, so this changes nothing there. It makes the migration safe anywhere.)
-- The old app_meta row stays in place, unused. Migrations never delete data.
UPDATE users SET shop_open = 0
WHERE (SELECT value FROM app_meta WHERE key = 'shop_enabled') = '0';
