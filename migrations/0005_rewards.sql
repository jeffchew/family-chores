-- Additive only (ADR 0004). Rewards shop: the rewards a parent offers, which kids may buy each
-- one, and the store-wide on/off switch (ADR 0010). Buying arrives in Phase 5.
-- Design: docs/architecture.md section 3. Rules: docs/spec.md section 5.7.
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 3 on purpose: this migration adds the shop catalog, not a new phase.

-- rewards: one thing a kid can spend money on ("30 minutes of games, $2"). A reward is archived,
-- never deleted, so Phase 5 purchases can still show its title after it is retired.
CREATE TABLE rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK (length(title) > 0),
  description TEXT NOT NULL DEFAULT '',
  -- What one purchase costs. At least 1, otherwise the reward would be free.
  price_cents INTEGER NOT NULL CHECK (price_cents >= 1),
  -- How many times one kid may buy this reward in one New York day. At least 1, otherwise it
  -- could never be bought. Enforced when buying arrives in Phase 5.
  daily_limit INTEGER NOT NULL DEFAULT 1 CHECK (daily_limit >= 1),
  -- Short kebab-case key such as "game-console". The web app owns the list of icons it can
  -- draw (ADR 0009). NULL shows the default icon.
  icon TEXT,
  -- 1 hides the reward from the shop. Past purchases are kept.
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL
);

-- reward_kids: which kids may buy a reward. One row per (reward, kid), so a reward can be offered
-- to one kid or both. Editing a reward replaces its rows. They hold no history, because Phase 5
-- purchases point at the reward and the kid directly.
CREATE TABLE reward_kids (
  reward_id INTEGER NOT NULL REFERENCES rewards (id),
  kid_id INTEGER NOT NULL REFERENCES users (id),
  PRIMARY KEY (reward_id, kid_id)
);

-- A kid's shop: every reward offered to this kid (ADR 0003: kid-facing queries filter on kid_id).
CREATE INDEX reward_kids_kid ON reward_kids (kid_id);

-- The store-wide switch. '1' means kids can buy, '0' means the shop is closed for every reward.
-- It lives in app_meta because it is one app-level fact, not a per-reward setting.
INSERT INTO app_meta (key, value) VALUES ('shop_enabled', '1');
