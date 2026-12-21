// Tests for the kid screen frame (src/web/views/KidScreens.tsx): that the weekly goal card on Home
// can send a kid to the Goal pane of Investments, and that a plain tap on the Investments tab
// still starts on Savings. The screens themselves are stand-ins that show what they were given.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../src/web/api';

vi.mock('../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/api')>()),
  api: vi.fn().mockResolvedValue({ balanceCents: 100 }),
}));
vi.mock('../../src/web/views/Home', () => ({
  KidHome: (p: { goalCard?: { onSeeGoal: () => void } }) => (
    <button onClick={() => p.goalCard?.onSeeGoal()}>see goal</button>
  ),
}));
vi.mock('../../src/web/views/MyChores', () => ({ MyChores: () => <div>chores</div> }));
vi.mock('../../src/web/views/Shop', () => ({ Shop: () => <div>shop</div> }));
vi.mock('../../src/web/views/Investments', () => ({
  Investments: (p: { initialPane?: string; theme?: string }) => (
    <div>{`investments ${p.initialPane} ${p.theme}`}</div>
  ),
}));

import { KidScreens, type KidView } from '../../src/web/views/KidScreens';

const me = { id: 3, displayName: 'Maya', role: 'kid' } as unknown as Me;

// App.tsx owns the open screen, so the test does too.
function Harness({ theme }: { theme?: 'g10' | 'g100' }) {
  const [view, setView] = useState<KidView>('home');
  return <KidScreens me={me} view={view} onView={setView} theme={theme} />;
}

beforeEach(() => vi.clearAllMocks());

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
});
