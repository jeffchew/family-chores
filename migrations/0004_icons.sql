-- Additive only (ADR 0004). Optional Carbon icon for a chore (ADR 0009).
-- Why a column on the template: the icon belongs to the chore itself, so every kid who gets the
-- chore sees the same one, and editing the chore changes it for all of them.
-- The value is a short lower-case key such as 'trash-can' or 'dog-walker'. The web app maps the
-- key to a Carbon icon, so the database never stores component names or markup. NULL means no
-- icon. Existing chores stay NULL, so nothing changes for them.
ALTER TABLE chore_templates ADD COLUMN icon TEXT;
