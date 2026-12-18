-- Additive only (ADR 0004). Kid chat activity logs for parent Chat insights (ADR 0030).
-- All timestamps are UTC epoch seconds; local_day and local_hour are America/New_York.
-- schema_phase stays at 5.

CREATE TABLE kid_chat_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users(id),
  conversation_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL CHECK (turn_index >= 1),
  prompt_text TEXT NOT NULL,
  reply_text TEXT,
  used_starter INTEGER NOT NULL DEFAULT 0 CHECK (used_starter IN (0, 1)),
  tools_used TEXT NOT NULL DEFAULT '[]',
  topic TEXT NOT NULL CHECK (topic IN ('chores', 'balance', 'rewards', 'transfers', 'bonuses', 'general')),
  status TEXT NOT NULL CHECK (status IN ('ok', 'rate_limited', 'error')),
  tool_rounds INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  local_day TEXT NOT NULL,
  local_hour INTEGER NOT NULL CHECK (local_hour BETWEEN 0 AND 23),
  created_at INTEGER NOT NULL
);

-- Household-wide recent feed, date-range rollups, and age-based pruning without scanning the table.
CREATE INDEX kid_chat_logs_created ON kid_chat_logs (created_at DESC);

-- Per-kid filtered queries and rollups.
CREATE INDEX kid_chat_logs_kid_created ON kid_chat_logs (kid_id, created_at DESC);

-- Grouping turns into a conversation thread.
CREATE INDEX kid_chat_logs_conversation ON kid_chat_logs (conversation_id, turn_index);
