// On-demand Gemini theme summary tile and safe Markdown renderer for Chat insights (ADR 0030).
// Permanent.
// Why it exists: keeps digest request state, error messaging, and Markdown rendering isolated
// from the main ChatInsights dashboard and Q&A log.
// Run by: ChatInsights.tsx.

import { useCallback, useState, type ReactNode } from 'react';
import { Button, InlineLoading, InlineNotification, Tile } from '@carbon/react';
import {
  ApiError,
  generateChatDigest,
  type ChatDigestResponse,
  type ChatInsightsRange,
} from '../../api';

/** Renders inline `**bold**` segments safely without HTML injection. */
function renderInlineBold(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <span key={idx}>{part}</span>;
  });
}

/** Renders the short Markdown bullet summary returned by Gemini safely as React elements. */
function DigestMarkdown({ text }: { text: string }) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const blocks: ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = (keyPrefix: string) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul className="insights-digest-list" key={`${keyPrefix}-ul`}>
        {bullets.map((item, idx) => (
          <li key={idx}>{renderInlineBold(item)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  lines.forEach((line, idx) => {
    if (/^[-*•]\s+/.test(line)) {
      bullets.push(line.replace(/^[-*•]\s+/, ''));
      return;
    }
    flushBullets(`b-${idx}`);
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push(
        <h3 className="insights-digest-heading" key={`h-${idx}`}>
          {renderInlineBold(line.replace(/^#{1,3}\s+/, ''))}
        </h3>,
      );
      return;
    }
    blocks.push(
      <p className="insights-digest-paragraph" key={`p-${idx}`}>
        {renderInlineBold(line)}
      </p>,
    );
  });
  flushBullets('end');

  return <div className="insights-digest-body">{blocks}</div>;
}

/** Turns a Worker error on the AI digest route into clear parent-facing guidance. */
function describeDigestError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'chat_unavailable') {
      return 'Gemini is not set up yet. Add GEMINI_API_KEY to the Worker to generate summaries.';
    }
    if (err.code === 'chat_rate_limited') {
      return 'Gemini hit its free-tier rate limit for now. Please try again in a minute.';
    }
  }
  return 'Could not generate a summary right now. Try again in a moment.';
}

/** On-demand AI theme summary tile for the currently selected range and kid filter. */
export function ChatInsightsDigestCard({
  range,
  selectedKidId,
  offline,
  hasMessages,
}: {
  range: ChatInsightsRange;
  selectedKidId: number | undefined;
  offline: boolean;
  hasMessages: boolean;
}) {
  const digestKey = `${range}:${selectedKidId ?? 'all'}`;
  const [digestState, setDigestState] = useState<{
    key: string;
    loading: boolean;
    data: ChatDigestResponse | null;
    error: string | null;
  }>({ key: '', loading: false, data: null, error: null });

  const digest = digestState.key === digestKey ? digestState.data : null;
  const digestLoading = digestState.key === digestKey && digestState.loading;
  const digestError = digestState.key === digestKey ? digestState.error : null;

  const handleGenerateDigest = useCallback(async () => {
    setDigestState({ key: digestKey, loading: true, data: null, error: null });
    try {
      const data = await generateChatDigest({ days: range, kidId: selectedKidId });
      setDigestState({ key: digestKey, loading: false, data, error: null });
    } catch (err) {
      setDigestState({
        key: digestKey,
        loading: false,
        data: null,
        error: describeDigestError(err),
      });
    }
  }, [range, selectedKidId, digestKey]);

  return (
    <Tile className="insights-digest-tile">
      <div className="insights-digest-head">
        <div>
          <h2>AI theme summary</h2>
          <p className="chore-meta">
            Runs on demand with Gemini to highlight themes, confusion, or off-topic questions.
          </p>
        </div>
        <Button
          kind="tertiary"
          size="sm"
          disabled={offline || digestLoading || !hasMessages}
          onClick={() => void handleGenerateDigest()}
        >
          {digest ? 'Refresh summary' : 'Summarize themes'}
        </Button>
      </div>
      {digestLoading && <InlineLoading description="Summarizing kid questions" />}
      {digestError && (
        <InlineNotification
          className="insights-notice"
          kind="error"
          lowContrast
          hideCloseButton
          title={digestError}
        />
      )}
      {digest && !digestLoading && (
        <>
          <DigestMarkdown text={digest.summary} />
          <p className="chore-meta">
            Analyzed {digest.promptCount} {digest.promptCount === 1 ? 'question' : 'questions'}
            {digest.truncated ? ' (most recent 100)' : ''}.
          </p>
        </>
      )}
    </Tile>
  );
}
