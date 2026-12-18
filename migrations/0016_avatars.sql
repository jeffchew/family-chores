-- Additive only (ADR 0004). Profile images (ADR 0026). All timestamps are UTC epoch seconds.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- One small picture per person, kept in the database so there is no new service to run or pay for
-- (ADR 0002). The browser crops the photo to a square and shrinks it to 256 x 256 before upload, and
-- the Worker refuses anything over 100 KB, so a row stays tiny.
-- Why a separate table and not a column on users: the users table is read on every request, and a
-- picture should not ride along with it.
-- updated_at doubles as the picture's version. The web app puts it in the image URL (?v=...), so a
-- new picture gets a new URL and the old one can be cached for a long time.
CREATE TABLE user_avatars (
  user_id      INTEGER PRIMARY KEY REFERENCES users (id),
  content_type TEXT    NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
  bytes        BLOB    NOT NULL,
  updated_at   INTEGER NOT NULL
);
