-- Additive only (ADR 0004). A parent can pick a short sound that plays when a kid buys a reward.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- Short key such as "coin". The web app owns the list of sounds it can play (public/sounds)
-- and the Worker checks the key against the same list, as for icons (ADR 0009). NULL means no
-- sound, which is also what every existing reward gets.
ALTER TABLE rewards ADD COLUMN sound TEXT;
