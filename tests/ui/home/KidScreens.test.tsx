// Tests for the kid screen frame (src/web/views/KidScreens.tsx): that the weekly goal card on Home
// can send a kid to the Goal pane of Investments, and that a plain tap on the Investments tab
// still starts on Savings. The screens themselves are stand-ins that show what they were given.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../src/web/api';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
}));
vi.mock('../../../src/web/views/home/KidHome', () => ({
  KidHome: (p: {
    goalCard?: { onSeeGoal: () => void };
    interestReady?: { cents: number; weeksCount: number };
  }) => (
    <div>
      <button onClick={() => p.goalCard?.onSeeGoal()}>see goal</button>
      {p.interestReady && p.interestReady.cents > 0 && (
        <span>{`interest ${p.interestReady.cents}w${p.interestReady.weeksCount}`}</span>
      )}
    </div>
  ),
}));
vi.mock('../../../src/web/views/chores/MyChores', () => ({
  MyChores: (p: { kidName?: string; refresh?: number; onBonusCancelled?: () => void }) => (
    <div>
      <span>{`chores ${p.kidName ?? ''} r=${p.refresh ?? 0}`}</span>
      <button onClick={() => p.onBonusCancelled?.()}>bonus cancelled</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/chores/RequestBonusModal', () => ({
  RequestBonusModal: (p: { onDone: () => void; onClose: () => void }) => (
    <div>
      <button onClick={p.onDone}>submit bonus</button>
      <button onClick={p.onClose}>close bonus</button>
    </div>
  ),
}));
vi.mock('../../../src/web/views/rewards/Shop', () => ({ Shop: () => <div>shop</div> }));
vi.mock('../../../src/web/views/investments/Investments', () => ({
  Investments: (p: { initialPane?: string; theme?: string }) => (
    <div>{`investments ${p.initialPane} ${p.theme}`}</div>
  ),
}));

import { KidScreens, type KidView } from '../../../src/web/views/home/KidScreens';

const me = { id: 3, displayName: 'Maya', role: 'kid' } as unknown as Me;

// App.tsx owns the open screen, so the test does too.
function Harness({ theme }: { theme?: 'g10' | 'g100' }) {
  const [view, setView] = useState<KidView>('home');
  return <KidScreens me={me} view={view} onView={setView} theme={theme} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.mockResolvedValue({ balanceCents: 100 });
});

describe('KidScreens', () => {
  it('opens Investments on the Goal pane when the goal card asks for it', async () => {
    const user = userEvent.setup();
    render(<Harness theme="g100" />);
    await user.click(screen.getByRole('button', { name: 'see goal' }));
    expect(await screen.findByText('investments goal g100')).toBeTruthy();
  });

  it('opens Investments on Savings from the tab and forwards the light theme', async () => {
    const user = userEvent.setup();
    render(<Harness theme="g10" />);
    await user.click(screen.getByRole('tab', { name: 'Investments' }));
    expect(await screen.findByText('investments undefined g10')).toBeTruthy();
  });

  it('forwards ready Savings interest from the balance payload to Home and badges Investments', async () => {
    apiMock.mockResolvedValue({
      balanceCents: 100,
      savingsCents: 25000,
      savingsInterestReadyCents: 250,
      savingsInterestReadyWeeks: 2,
    });
    render(<Harness theme="g100" />);
    expect(await screen.findByText('interest 250w2')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Investments (1)' })).toBeTruthy();
  });

  it('refreshes Chores with kidName after requesting a bonus and clears the notice on cancel', async () => {
    const user = userEvent.setup();
    render(<Harness theme="g100" />);
    await user.click(screen.getByRole('tab', { name: 'Chores' }));
    expect(await screen.findByText('chores Maya r=0')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Request bonus' }));
    await user.click(await screen.findByRole('button', { name: 'submit bonus' }));
    expect(await screen.findByText('chores Maya r=1')).toBeTruthy();
    expect(screen.getByText('Bonus request sent.')).toBeTruthy();
    expect(screen.getByText('It shows under Pending until a parent approves it.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'bonus cancelled' }));
    expect(screen.queryByText('Bonus request sent.')).toBeNull();
  });
});
