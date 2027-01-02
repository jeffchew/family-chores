// Paginated kid question & reply log section for parent Chat insights (ADR 0030). Permanent.
// Why it exists: keeps the topic filter chips, expandable reply cards, and pagination UI separate
// from the summary charts in ChatInsights.tsx.
// Run by: ChatInsights.tsx.

import { useState } from 'react';
import { Button, InlineLoading, InlineNotification, Pagination, Tag, Tile } from '@carbon/react';
import type { ChatLogItem, ChatLogsResponse, ChatTopic } from '../../api';
import { formatDateTime } from '../../lib/format';
import { TOPIC_META } from './chatInsightsCharts';

const PAGE_SIZES = [10, 25, 50];

/** Formats a tool name like `query_chore_completions` as `Chore completions`. */
function formatToolName(tool: string): string {
  if (tool === 'reject_off_topic') return 'Off-topic blocked';
  return tool
    .replace(/^(query_|list_)/, '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** Topic filter chips, paginated Q&A cards, and expandable assistant reply details. */
export function ChatInsightsLogSection({
  selectedTopic,
  onSelectTopic,
  logs,
  logsLoading,
  logsError,
  offline,
  page,
  pageSize,
  onPageChange,
}: {
  selectedTopic: ChatTopic | undefined;
  onSelectTopic: (next: ChatTopic | undefined) => void;
  logs: ChatLogsResponse | null;
  logsLoading: boolean;
  logsError: string | null;
  offline: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number, pageSize: number) => void;
}) {
  const [expandedId, setExpandedId] = useState<number | null>(null);

  return (
    <section className="insights-log-section" aria-label="Question and reply log">
      <div className="insights-log-head">
        <h2>Questions &amp; replies</h2>
        <div className="insights-topic-filters" role="group" aria-label="Filter by topic">
          <button
            type="button"
            className={`insights-topic-chip${selectedTopic === undefined ? ' insights-topic-chip-active' : ''}`}
            aria-pressed={selectedTopic === undefined}
            onClick={() => onSelectTopic(undefined)}
          >
            All topics
          </button>
          {(Object.keys(TOPIC_META) as ChatTopic[]).map((topic) => {
            const active = selectedTopic === topic;
            return (
              <button
                key={topic}
                type="button"
                className={`insights-topic-chip${active ? ' insights-topic-chip-active' : ''}`}
                aria-pressed={active}
                onClick={() => onSelectTopic(active ? undefined : topic)}
              >
                {TOPIC_META[topic].label}
              </button>
            );
          })}
        </div>
      </div>

      {logsError && (
        <InlineNotification
          className="insights-notice"
          kind="error"
          lowContrast
          hideCloseButton
          title={logsError}
        />
      )}

      {logsLoading && !logs && !offline && <InlineLoading description="Loading questions" />}

      {logs && logs.items.length === 0 && (
        <p className="chore-meta">No questions match these filters.</p>
      )}

      {logs && logs.items.length > 0 && (
        <>
          <div className="insights-log-list">
            {logs.items.map((item: ChatLogItem) => {
              const isExpanded = expandedId === item.id;
              const topicInfo = TOPIC_META[item.topic];
              return (
                <Tile key={item.id} className="insights-log-card">
                  <div className="insights-log-meta">
                    <span className="insights-log-kid">{item.kidName}</span>
                    <span className="chore-meta">{formatDateTime(item.createdAt)}</span>
                    <Tag type={topicInfo.tagType} size="sm">
                      {topicInfo.label}
                    </Tag>
                    <Tag type={item.usedStarter ? 'gray' : 'high-contrast'} size="sm">
                      {item.usedStarter ? 'Starter' : 'Custom'}
                    </Tag>
                    {item.turnIndex > 1 && (
                      <Tag type="outline" size="sm">
                        Turn {item.turnIndex}
                      </Tag>
                    )}
                    {item.status === 'rate_limited' && (
                      <Tag type="warm-gray" size="sm">
                        Rate limited
                      </Tag>
                    )}
                    {item.status === 'error' && (
                      <Tag type="red" size="sm">
                        Error
                      </Tag>
                    )}
                  </div>

                  <p className="insights-log-prompt">{item.promptText}</p>

                  <div className="insights-log-actions">
                    <Button
                      kind="ghost"
                      size="sm"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                    >
                      {isExpanded ? 'Hide reply' : 'Show reply & details'}
                    </Button>
                  </div>

                  {isExpanded && (
                    <div className="insights-log-reply">
                      <p className="insights-log-reply-label">Assistant reply</p>
                      <p className="insights-log-reply-text">
                        {item.replyText ?? 'No reply was generated for this turn.'}
                      </p>
                      <p className="chore-meta">
                        {item.toolsUsed.length > 0
                          ? `Tools used: ${item.toolsUsed.map(formatToolName).join(', ')}`
                          : 'Answered from live account summary (no tool calls)'}
                        {item.latencyMs !== null ? ` · ${(item.latencyMs / 1000).toFixed(1)}s` : ''}
                      </p>
                    </div>
                  )}
                </Tile>
              );
            })}
          </div>

          {logs.total > pageSize && (
            <Pagination
              className="home-pagination"
              page={page}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              totalItems={logs.total}
              onChange={({ page: nextPage, pageSize: nextSize }) =>
                onPageChange(nextPage, nextSize)
              }
            />
          )}
        </>
      )}
    </section>
  );
}
