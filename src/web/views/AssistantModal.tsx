// Full-screen read-only Gemini assistant powered by Carbon AI Chat. Permanent.
//
// Why lazy-loaded in its own file: `@carbon/ai-chat` and `@carbon/web-components` are only
// downloaded when someone taps the chat button in the header, keeping initial app load small.
// Theme tokens (`--cds-*`) are inherited automatically from `<Theme className="app-root">` in
// App.tsx. Session persistence is overridden to a no-op so shared family devices never leave a
// conversation in `sessionStorage` (ADR 0003).
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  BusEventType,
  ChatCustomElement,
  CornersType,
  MessageResponseTypes,
  MinimizeButtonIconType,
  type BusEventViewChange,
  type ChatInstance,
  type CustomSendMessageOptions,
  type HeaderConfig,
  type HomeScreenConfig,
  type LauncherConfig,
  type LayoutConfig,
  type MessageRequest,
  type PersistedStateConfig,
  type PublicConfig,
  type PublicConfigMessaging,
} from '@carbon/ai-chat';
import { ApiError, sendChatMessage, type ChatTurn, type Me } from '../api';
import { SAVINGS_EXPLAINER_PROMPT } from '../lib/savings';

// Matches the server-side caps in src/worker/routes/chat.ts.
const MAX_HISTORY_TURNS = 12;
const MAX_PRIOR_HISTORY_PAIRS = Math.floor((MAX_HISTORY_TURNS - 1) / 2);
const MAX_MODEL_HISTORY_CHARS = 8000;
const MAX_TOTAL_HISTORY_CHARS = 24_000;
// Matches the server-side GEMINI_MODEL in src/worker/services/gemini.ts.
const GEMINI_MODEL = 'gemini-3.5-flash-lite';

interface AssistantModalProps {
  me: Me;
  offline: boolean;
  /** Optional canned prompt to auto-send as soon as the chat renders (e.g. Time Vault explainer). */
  initialPrompt?: string;
  onClose: () => void;
}

/** Turns a Worker or network failure into a plain-language assistant message. */
function describeChatError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'chat_unavailable') {
      return 'The assistant is not set up yet. A parent needs to add GEMINI_API_KEY to the Worker.';
    }
    if (err.code === 'chat_rate_limited') {
      return 'The assistant hit its free-tier rate limit for now. Please try again in a minute.';
    }
    if (err.code === 'invalid_input') {
      return 'That message was too long to send. Try making it shorter (under 1,000 characters) or restarting the chat.';
    }
    if (err.status === 401) {
      return 'Your session ended. Close this window and sign in again.';
    }
  }
  return 'Could not reach the assistant right now. Please try again in a moment.';
}

const PARENT_STARTERS = [
  'How many chores did everyone finish this week?',
  'How are the kids doing on streaks, badges, and challenges?',
  'Show transfers between the kids',
  "What is each kid's current balance?",
] as const;

const KID_STARTERS = [
  'How close am I to my badges and countdown challenge?',
  SAVINGS_EXPLAINER_PROMPT,
  'How many chores did I finish this week?',
  'What rewards can I afford right now?',
] as const;

const KID_STARTER_SET = new Set<string>(KID_STARTERS);

/**
 * Full-screen overlay hosting Carbon AI Chat. Closing works via the built-in close (X) button in
 * Carbon AI Chat's header or pressing Escape.
 */
export function AssistantModal({ me, offline, initialPrompt, onClose }: AssistantModalProps) {
  const historyRef = useRef<ChatTurn[]>([]);
  // Groups multi-turn exchanges into one conversation for parent Chat insights (ADR 0030).
  const conversationIdRef = useRef<string>(crypto.randomUUID());
  const offlineRef = useRef(offline);
  const onCloseRef = useRef(onClose);
  const sentInitialPromptRef = useRef(false);

  useEffect(() => {
    offlineRef.current = offline;
  }, [offline]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Prevent the page underneath from scrolling while the full-screen chat is open, and let
  // Escape close it for keyboard users.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const header = useMemo<HeaderConfig>(
    () => ({
      isOn: true,
      title: 'Chores Assistant',
      minimizeButtonIconType: MinimizeButtonIconType.CLOSE,
      showRestartButton: true,
    }),
    [],
  );

  // Override Carbon AI Chat's default "Powered by IBM watsonx" placeholder text in the AI button
  // popover so users see that this read-only assistant actually runs on Google Gemini.
  const strings = useMemo<PublicConfig['strings']>(
    () => ({
      ai_slug_label: 'AI explained',
      ai_slug_title: 'Powered by Google Gemini',
      ai_slug_description:
        me.role === 'parent'
          ? `Uses Google Gemini (${GEMINI_MODEL}) in read-only mode to answer questions about household chores, balances, rewards, investments, and transfers. It cannot make changes.`
          : `Uses Google Gemini (${GEMINI_MODEL}) in read-only mode to answer questions about your chores, balance, rewards, investments, and transfers. It cannot see anyone else's data or make changes. Parents can review your chat activity.`,
    }),
    [me.role],
  );

  const homescreen = useMemo<HomeScreenConfig>(
    () => ({
      isOn: true,
      greeting:
        me.role === 'parent'
          ? 'Ask about chores, balances, rewards, investments, or transfers.'
          : 'Ask about your chores, balance, rewards, investments, or transfers. Parents can review chat activity.',
      starters: {
        isOn: true,
        buttons: (me.role === 'parent' ? PARENT_STARTERS : KID_STARTERS).map((label) => ({
          label,
        })),
      },
    }),
    [me.role],
  );

  const layout = useMemo<LayoutConfig>(
    () => ({
      showFrame: false,
      hasContentMaxWidth: true,
      corners: CornersType.SQUARE,
    }),
    [],
  );

  const launcher = useMemo<LauncherConfig>(() => ({ isOn: false }), []);

  // Disable Carbon AI Chat's default sessionStorage write so a shared device never retains a
  // previous person's conversation after sign-out.
  const persistedState = useMemo<PersistedStateConfig>(() => ({ onStateChange: () => {} }), []);

  const messaging = useMemo<PublicConfigMessaging>(
    () => ({
      skipWelcome: true,
      messageTimeoutSecs: 45,
      customSendMessage: async (
        request: MessageRequest,
        requestOptions: CustomSendMessageOptions,
        instance: ChatInstance,
      ) => {
        const text = request.input.text?.trim();
        if (!text) return;

        const deliver = async (replyText: string) => {
          await instance.messaging.addMessage({
            id: crypto.randomUUID(),
            request_id: request.id,
            output: {
              generic: [
                {
                  response_type: MessageResponseTypes.TEXT,
                  text: replyText,
                },
              ],
            },
          });
        };

        if (offlineRef.current) {
          await deliver("You're offline right now. Reconnect to ask the assistant.");
          return;
        }

        // Keep only complete (user, model) pairs so the sent transcript always starts with a user
        // turn, alternates cleanly, and stays within the server's total character budget.
        let prior = historyRef.current.slice(-(MAX_PRIOR_HISTORY_PAIRS * 2));
        if (prior.length % 2 === 1) prior = prior.slice(1);
        while (
          prior.length >= 2 &&
          prior.reduce((sum, turn) => sum + turn.text.length, text.length) > MAX_TOTAL_HISTORY_CHARS
        ) {
          prior = prior.slice(2);
        }
        const nextTurns: ChatTurn[] = [...prior, { role: 'user', text }];
        const usedStarter = historyRef.current.length === 0 && KID_STARTER_SET.has(text);

        try {
          const { reply } = await sendChatMessage(nextTurns, {
            signal: requestOptions.signal,
            conversationId: conversationIdRef.current,
            usedStarter,
          });
          const historyReply =
            reply.length > MAX_MODEL_HISTORY_CHARS
              ? `${reply.slice(0, MAX_MODEL_HISTORY_CHARS - 1)}…`
              : reply;
          const updated: ChatTurn[] = [...nextTurns, { role: 'model', text: historyReply }];
          historyRef.current = updated.slice(-MAX_HISTORY_TURNS);
          await deliver(reply);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          await deliver(describeChatError(err));
        }
      },
    }),
    [],
  );

  const onBeforeRender = useCallback((instance: ChatInstance) => {
    instance.on({
      type: BusEventType.RESTART_CONVERSATION,
      handler: () => {
        historyRef.current = [];
        conversationIdRef.current = crypto.randomUUID();
      },
    });
  }, []);

  // When opened from the Investments tab's "Questions about how investing works?" link, auto-send
  // the canned explainer prompt so the kid sees both the question and the answer immediately.
  const onAfterRender = useCallback(
    (instance: ChatInstance) => {
      if (initialPrompt && !sentInitialPromptRef.current) {
        sentInitialPromptRef.current = true;
        void instance.send(initialPrompt).catch(() => undefined);
      }
    },
    [initialPrompt],
  );

  // Carbon AI Chat's header Close button toggles `mainWindow` to false; close our full-screen
  // overlay when that happens.
  const onViewChange = useCallback((event: BusEventViewChange) => {
    if (!event.newViewState.mainWindow) {
      onCloseRef.current();
    }
  }, []);

  return (
    <div
      className="assistant-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Chores Assistant"
    >
      <ChatCustomElement
        className="assistant-chat"
        assistantName="Chores Assistant"
        openChatByDefault
        shouldTakeFocusIfOpensAutomatically
        disableCustomElementMobileEnhancements
        shouldSanitizeHTML
        header={header}
        homescreen={homescreen}
        layout={layout}
        launcher={launcher}
        persistedState={persistedState}
        strings={strings}
        messaging={messaging}
        onBeforeRender={onBeforeRender}
        onAfterRender={onAfterRender}
        onViewChange={onViewChange}
      />
    </div>
  );
}
