// Tests for AssistantModal.tsx (ADR 0003, ADR 0030): the full-screen read-only assistant.
// Carbon AI Chat itself is a third-party web component, so only `ChatCustomElement` is stubbed:
// the stub records the props the modal gives it and calls the render hooks the way Carbon does.
// The network is faked through `sendChatMessage` (api.ts). Tests then drive the chat the way
// Carbon would: by calling the `customSendMessage` the modal handed over.
import { act, render, screen } from '@testing-library/react';
import { useEffect, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCustomElement } from '@carbon/ai-chat';
import { ApiError, type ChatTurn, type Me } from '../../src/web/api';
import { SAVINGS_EXPLAINER_PROMPT } from '../../src/web/lib/savings';

type ChatProps = ComponentProps<typeof ChatCustomElement>;

const chat = vi.hoisted(() => ({
  props: null as unknown,
  instance: null as unknown,
  renders: 0,
}));
const sendChatMessageMock = vi.hoisted(() => vi.fn());

vi.mock('@carbon/ai-chat', () => ({
  BusEventType: { RESTART_CONVERSATION: 'restartConversation' },
  CornersType: { SQUARE: 'square' },
  MessageResponseTypes: { TEXT: 'text' },
  MinimizeButtonIconType: { CLOSE: 'close' },
  ChatCustomElement: (props: ChatProps) => {
    chat.props = props;
    useEffect(() => {
      chat.renders += 1;
      props.onBeforeRender?.(chat.instance as never);
      props.onAfterRender?.(chat.instance as never);
      // Carbon calls these hooks once, when the chat first renders.
    }, []);
    return <div data-testid="chat" />;
  },
}));

vi.mock('../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/api')>()),
  sendChatMessage: sendChatMessageMock,
}));

import { AssistantModal } from '../../src/web/views/AssistantModal';

interface FakeInstance {
  on: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  messaging: { addMessage: ReturnType<typeof vi.fn> };
}

const kid: Me = { id: 2, role: 'kid', displayName: 'Maya', avatarVersion: null };
const parent: Me = { id: 1, role: 'parent', displayName: 'Alex', avatarVersion: null };

function props(): ChatProps {
  return chat.props as ChatProps;
}
function instance(): FakeInstance {
  return chat.instance as FakeInstance;
}

function renderModal(over: Partial<ComponentProps<typeof AssistantModal>> = {}) {
  const onClose = vi.fn();
  const view = render(<AssistantModal me={kid} offline={false} onClose={onClose} {...over} />);
  return { onClose, ...view };
}

let requestCount = 0;
/** What Carbon does when someone sends a message. */
async function say(text: string | undefined, signal?: AbortSignal) {
  requestCount += 1;
  const send = props().messaging?.customSendMessage;
  if (!send) throw new Error('no customSendMessage');
  await act(async () => {
    await send(
      { id: `req-${requestCount}`, input: { text } } as never,
      { signal } as never,
      instance() as never,
    );
  });
}

/** Everything the assistant has shown so far, as plain text, in order. */
function shown(): string[] {
  return instance().messaging.addMessage.mock.calls.map(
    (call) => (call[0] as { output: { generic: { text: string }[] } }).output.generic[0]!.text,
  );
}

/** The conversation sent to the server on the nth request (1-based). */
function sentTurns(n: number): ChatTurn[] {
  return sendChatMessageMock.mock.calls[n - 1]![0] as ChatTurn[];
}
function sentOptions(n: number) {
  return sendChatMessageMock.mock.calls[n - 1]![1] as {
    signal?: AbortSignal;
    conversationId?: string;
    usedStarter?: boolean;
  };
}

beforeEach(() => {
  requestCount = 0;
  sendChatMessageMock.mockReset();
  sendChatMessageMock.mockResolvedValue({ reply: 'ok' });
  chat.props = null;
  chat.renders = 0;
  chat.instance = {
    on: vi.fn(),
    send: vi.fn().mockResolvedValue(undefined),
    messaging: { addMessage: vi.fn().mockResolvedValue(undefined) },
  } satisfies FakeInstance;
  document.body.style.overflow = '';
  sessionStorage.clear();
});

afterEach(() => {
  document.body.style.overflow = '';
});

describe('AssistantModal frame', () => {
  it('is a modal dialog named for the assistant', () => {
    renderModal();
    const dialog = screen.getByRole('dialog', { name: 'Chores Assistant' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByTestId('chat')).toBeTruthy();
  });

  it('opens the chat straight away, without a launcher button or welcome message', () => {
    renderModal();
    expect(props().openChatByDefault).toBe(true);
    expect(props().header?.showRestartButton).toBe(true);
    expect(props().homescreen?.isOn).toBe(true);
    expect(props().launcher?.isOn).toBe(false);
    expect(props().messaging?.skipWelcome).toBe(true);
  });

  it('keeps the page underneath from scrolling, and gives scrolling back on close', () => {
    document.body.style.overflow = 'auto';
    const { unmount } = renderModal();
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('auto');
  });

  it('closes on Escape, and stops listening once closed', () => {
    const { onClose, unmount } = renderModal();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls the latest onClose, not the one it first opened with', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<AssistantModal me={kid} offline={false} onClose={first} />);
    rerender(<AssistantModal me={kid} offline={false} onClose={second} />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('closes when the chat’s own close button hides the main window', () => {
    const { onClose } = renderModal();
    act(() => {
      props().onViewChange?.({ newViewState: { mainWindow: true } } as never, instance() as never);
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      props().onViewChange?.({ newViewState: { mainWindow: false } } as never, instance() as never);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('never leaves the conversation in session storage on a shared device', () => {
    renderModal();
    const persisted = props().persistedState;
    expect(typeof persisted?.onStateChange).toBe('function');
    persisted?.onStateChange?.({ some: 'conversation' } as never);
    expect(sessionStorage.length).toBe(0);
  });

  it('asks the chat to sanitise HTML in replies', () => {
    renderModal();
    expect(props().shouldSanitizeHTML).toBe(true);
  });
});

describe('AssistantModal starters', () => {
  it('offers a kid questions about their own progress, including how Savings works', () => {
    renderModal({ me: kid });
    const labels = props().homescreen?.starters?.buttons?.map((b) => b.label);
    expect(labels).toHaveLength(4);
    expect(labels).toContain(SAVINGS_EXPLAINER_PROMPT);
    expect(props().homescreen?.starters?.isOn).toBe(true);
  });

  it('offers a parent household questions instead', () => {
    renderModal({ me: parent });
    const labels = props().homescreen?.starters?.buttons?.map((b) => b.label);
    expect(labels).toHaveLength(4);
    expect(labels).not.toContain(SAVINGS_EXPLAINER_PROMPT);
  });

  it('tells a kid, but not a parent, that parents can see the chat', () => {
    renderModal({ me: kid });
    expect(props().homescreen?.greeting).toContain('Parents can review chat activity');
    expect(props().strings?.ai_slug_description).toContain('Parents can review your chat activity');
    expect(props().strings?.ai_slug_description).toContain('cannot see anyone else');
  });

  it('describes the assistant to a parent as covering the household', () => {
    renderModal({ me: parent });
    expect(props().homescreen?.greeting).not.toContain('Parents can review');
    expect(props().strings?.ai_slug_description).not.toContain('Parents can review');
    expect(props().strings?.ai_slug_description).toContain('household');
  });
});

describe('AssistantModal sending', () => {
  it('ignores a blank message', async () => {
    renderModal();
    await say('   ');
    await say(undefined);
    expect(sendChatMessageMock).not.toHaveBeenCalled();
    expect(instance().messaging.addMessage).not.toHaveBeenCalled();
  });

  it('sends the trimmed question, and shows the reply as a text answer to that request', async () => {
    sendChatMessageMock.mockResolvedValue({ reply: 'You finished 3 chores.' });
    renderModal();
    await say('  How many chores did I finish?  ');
    expect(sentTurns(1)).toEqual([{ role: 'user', text: 'How many chores did I finish?' }]);
    expect(instance().messaging.addMessage).toHaveBeenCalledTimes(1);
    const message = instance().messaging.addMessage.mock.calls[0]![0] as {
      request_id: string;
      output: { generic: { response_type: string; text: string }[] };
    };
    expect(message.request_id).toBe('req-1');
    expect(message.output.generic).toEqual([
      { response_type: 'text', text: 'You finished 3 chores.' },
    ]);
  });

  it('passes the chat’s cancel signal to the request', async () => {
    renderModal();
    const controller = new AbortController();
    await say('hello', controller.signal);
    expect(sentOptions(1).signal).toBe(controller.signal);
  });

  it('keeps earlier turns, so a follow-up question has its context', async () => {
    sendChatMessageMock
      .mockResolvedValueOnce({ reply: 'Three.' })
      .mockResolvedValueOnce({ reply: 'Yes.' });
    renderModal();
    await say('How many?');
    await say('And last week?');
    expect(sentTurns(2)).toEqual([
      { role: 'user', text: 'How many?' },
      { role: 'model', text: 'Three.' },
      { role: 'user', text: 'And last week?' },
    ]);
  });

  it('files every message of a chat under one conversation', async () => {
    renderModal();
    await say('one');
    await say('two');
    const id = sentOptions(1).conversationId;
    expect(id).toBeTruthy();
    expect(sentOptions(2).conversationId).toBe(id);
  });

  describe('starters', () => {
    it('marks a kid’s first message as a starter when it is one of the suggested questions', async () => {
      renderModal({ me: kid });
      await say(SAVINGS_EXPLAINER_PROMPT);
      expect(sentOptions(1).usedStarter).toBe(true);
    });

    it('does not mark a typed question as a starter', async () => {
      renderModal({ me: kid });
      await say('What is for dinner?');
      expect(sentOptions(1).usedStarter).toBe(false);
    });

    it('only counts a starter as a starter when it opens the conversation', async () => {
      renderModal({ me: kid });
      await say('Hello');
      await say(SAVINGS_EXPLAINER_PROMPT);
      expect(sentOptions(2).usedStarter).toBe(false);
    });

    it('counts a starter again after the chat is restarted', async () => {
      renderModal({ me: kid });
      await say(SAVINGS_EXPLAINER_PROMPT);
      restart();
      await say(SAVINGS_EXPLAINER_PROMPT);
      expect(sentOptions(2).usedStarter).toBe(true);
    });
  });

  describe('restarting', () => {
    it('registers for the restart event once, before the chat renders', () => {
      renderModal();
      expect(instance().on).toHaveBeenCalledTimes(1);
      expect(instance().on.mock.calls[0]![0]).toMatchObject({ type: 'restartConversation' });
    });

    it('forgets the conversation and starts a new one', async () => {
      renderModal();
      await say('first');
      const before = sentOptions(1).conversationId;
      restart();
      await say('second');
      expect(sentTurns(2)).toEqual([{ role: 'user', text: 'second' }]);
      expect(sentOptions(2).conversationId).not.toBe(before);
    });
  });

  describe('when the assistant cannot answer', () => {
    it.each([
      [new ApiError(503, 'chat_unavailable'), 'GEMINI_API_KEY'],
      [new ApiError(429, 'chat_rate_limited'), 'rate limit'],
      [new ApiError(400, 'invalid_input'), 'too long'],
      [new ApiError(401, 'unauthorized'), 'sign in again'],
      [new ApiError(500, 'internal'), 'Could not reach the assistant'],
      [new TypeError('Failed to fetch'), 'Could not reach the assistant'],
    ])('explains %s in plain language', async (error, fragment) => {
      sendChatMessageMock.mockRejectedValue(error);
      renderModal();
      await say('hello');
      expect(shown()).toHaveLength(1);
      expect(shown()[0]).toContain(fragment);
    });

    it('says nothing when the request was cancelled', async () => {
      sendChatMessageMock.mockRejectedValue(new DOMException('aborted', 'AbortError'));
      renderModal();
      await say('hello');
      expect(instance().messaging.addMessage).not.toHaveBeenCalled();
    });

    it('does not remember a question that got no answer', async () => {
      sendChatMessageMock
        .mockRejectedValueOnce(new ApiError(500, 'internal'))
        .mockResolvedValueOnce({ reply: 'fine' });
      renderModal();
      await say('lost question');
      await say('second try');
      expect(sentTurns(2)).toEqual([{ role: 'user', text: 'second try' }]);
    });
  });

  describe('offline', () => {
    it('does not call the server, and says to reconnect', async () => {
      renderModal({ offline: true });
      await say('hello');
      expect(sendChatMessageMock).not.toHaveBeenCalled();
      expect(shown()).toHaveLength(1);
      expect(shown()[0]).toContain('offline');
    });

    it('follows the connection changing while the chat stays open', async () => {
      const onClose = vi.fn();
      const { rerender } = render(<AssistantModal me={kid} offline onClose={onClose} />);
      await say('one');
      expect(sendChatMessageMock).not.toHaveBeenCalled();
      rerender(<AssistantModal me={kid} offline={false} onClose={onClose} />);
      await say('two');
      expect(sendChatMessageMock).toHaveBeenCalledTimes(1);
      rerender(<AssistantModal me={kid} offline onClose={onClose} />);
      await say('three');
      expect(sendChatMessageMock).toHaveBeenCalledTimes(1);
    });

    it('does not count an offline message in the conversation', async () => {
      const onClose = vi.fn();
      const { rerender } = render(<AssistantModal me={kid} offline onClose={onClose} />);
      await say('typed offline');
      rerender(<AssistantModal me={kid} offline={false} onClose={onClose} />);
      await say('typed online');
      expect(sentTurns(1)).toEqual([{ role: 'user', text: 'typed online' }]);
    });
  });

  describe('how much of the conversation is sent', () => {
    it('sends at most the last five exchanges, starting with a question', async () => {
      renderModal();
      for (let i = 1; i <= 8; i += 1) {
        sendChatMessageMock.mockResolvedValueOnce({ reply: `answer ${i}` });
        await say(`question ${i}`);
      }
      const turns = sentTurns(8);
      expect(turns).toHaveLength(11);
      expect(turns[0]).toEqual({ role: 'user', text: 'question 3' });
      expect(turns.map((t) => t.role)).toEqual([
        'user',
        'model',
        'user',
        'model',
        'user',
        'model',
        'user',
        'model',
        'user',
        'model',
        'user',
      ]);
      expect(turns.at(-1)).toEqual({ role: 'user', text: 'question 8' });
    });

    it('keeps an answer of exactly the size limit whole in the remembered conversation', async () => {
      const exact = 'x'.repeat(8000);
      sendChatMessageMock.mockResolvedValueOnce({ reply: exact });
      renderModal();
      await say('tell me');
      await say('and?');
      expect(sentTurns(2)[1]!.text).toBe(exact);
    });

    it('keeps the conversation when it is exactly the size the server accepts', async () => {
      renderModal();
      const exchanges: [string, string][] = [
        ['a'.repeat(1000), 'y'.repeat(7000)],
        ['b'.repeat(1000), 'y'.repeat(7000)],
        ['c'.repeat(500), 'y'.repeat(7000)],
      ];
      for (const [question, reply] of exchanges) {
        sendChatMessageMock.mockResolvedValueOnce({ reply });
        await say(question);
      }
      await say('d'.repeat(500));
      const turns = sentTurns(4);
      expect(turns.reduce((sum, t) => sum + t.text.length, 0)).toBe(24_000);
      expect(turns).toHaveLength(7);
    });

    it('drops a whole exchange, never half of one, when only a little is over the limit', async () => {
      renderModal();
      const exchanges: [string, string][] = [
        ['a'.repeat(1000), 'y'.repeat(7000)],
        ['b'.repeat(1000), 'y'.repeat(7000)],
        ['c'.repeat(500), 'y'.repeat(7000)],
      ];
      for (const [question, reply] of exchanges) {
        sendChatMessageMock.mockResolvedValueOnce({ reply });
        await say(question);
      }
      await say('d'.repeat(501));
      const turns = sentTurns(4);
      expect(turns[0]).toEqual({ role: 'user', text: 'b'.repeat(1000) });
      expect(turns).toHaveLength(5);
    });

    it('trims a very long answer in the remembered conversation, but shows all of it', async () => {
      const long = 'x'.repeat(9000);
      sendChatMessageMock.mockResolvedValueOnce({ reply: long });
      renderModal();
      await say('tell me everything');
      expect(shown()[0]).toBe(long);
      await say('and?');
      const remembered = sentTurns(2)[1]!;
      expect(remembered.role).toBe('model');
      expect(remembered.text).toHaveLength(8000);
      expect(remembered.text.endsWith('…')).toBe(true);
    });

    it('drops the oldest exchanges first to stay inside the size the server accepts', async () => {
      renderModal();
      for (let i = 1; i <= 5; i += 1) {
        sendChatMessageMock.mockResolvedValueOnce({ reply: 'y'.repeat(9000) });
        await say(`question ${i}`);
      }
      await say('question 6');
      const turns = sentTurns(6);
      const total = turns.reduce((sum, t) => sum + t.text.length, 0);
      expect(total).toBeLessThanOrEqual(24_000);
      expect(turns[0]!.role).toBe('user');
      expect(turns.at(-1)).toEqual({ role: 'user', text: 'question 6' });
      // The most recent exchange is the one kept.
      expect(turns.some((t) => t.text === 'question 5')).toBe(true);
      expect(turns.some((t) => t.text === 'question 1')).toBe(false);
    });
  });
});

describe('AssistantModal opened with a question', () => {
  it('sends it once the chat has rendered', () => {
    renderModal({ initialPrompt: SAVINGS_EXPLAINER_PROMPT });
    expect(instance().send).toHaveBeenCalledTimes(1);
    expect(instance().send).toHaveBeenCalledWith(SAVINGS_EXPLAINER_PROMPT);
  });

  it('sends nothing when opened without one', () => {
    renderModal();
    expect(instance().send).not.toHaveBeenCalled();
  });

  it('sends it only once even if the screen redraws', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <AssistantModal me={kid} offline={false} initialPrompt="Why?" onClose={onClose} />,
    );
    rerender(<AssistantModal me={kid} offline initialPrompt="Why?" onClose={onClose} />);
    expect(instance().send).toHaveBeenCalledTimes(1);
  });

  it('carries on quietly when the chat refuses it', () => {
    instance().send.mockRejectedValue(new Error('not ready'));
    expect(() => renderModal({ initialPrompt: 'Why?' })).not.toThrow();
  });
});

/** The user restarting the chat from its header. */
function restart() {
  const registration = instance().on.mock.calls.find(
    (call) => (call[0] as { type: string }).type === 'restartConversation',
  );
  if (!registration) throw new Error('modal never listened for a restart');
  act(() => {
    (registration[0] as { handler: () => void }).handler();
  });
}
