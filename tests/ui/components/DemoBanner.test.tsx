// Tests for DemoBanner.tsx (ADR 0037).
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../src/web/api';
import { DemoBanner } from '../../../src/web/components/DemoBanner';

const maya: Me = {
  id: 2,
  role: 'kid',
  displayName: 'Maya',
  avatarVersion: null,
  isDemo: true,
  demoPersona: 'kid_1',
};

describe('DemoBanner', () => {
  it('renders demo notice and switches personas from the popover', async () => {
    const user = userEvent.setup();
    const onSwitch = vi.fn();

    render(
      <DemoBanner
        me={maya}
        switching={false}
        error={null}
        onSwitch={onSwitch}
        onDismissError={vi.fn()}
      />,
    );

    expect(screen.getByText('Demo mode — sample household data (resets daily)')).toBeTruthy();
    const trigger = screen.getByRole('button', { name: 'Switch demo user' });
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // Carbon v12 Popover autoAlign leaves `visibility: hidden` in happy-dom (zero layout boxes),
    // which zeroes ARIA name calculation on descendants, so locate the buttons via their text.
    const mayaBtn = screen.getByText('Maya').closest('button') as HTMLButtonElement | null;
    expect(mayaBtn).not.toBeNull();
    expect(mayaBtn?.disabled).toBe(true);
    expect(mayaBtn?.getAttribute('aria-current')).toBe('true');

    const alexBtn = screen.getByText('Alex').closest('button') as HTMLButtonElement | null;
    expect(alexBtn).not.toBeNull();
    expect(alexBtn?.getAttribute('aria-current')).toBeNull();
    fireEvent.click(alexBtn!);
    expect(onSwitch).toHaveBeenCalledWith('parent');
  });

  it('shows loading indicator while switching and displays errors', () => {
    render(
      <DemoBanner
        me={maya}
        switching
        error="Connection lost"
        onSwitch={vi.fn()}
        onDismissError={vi.fn()}
      />,
    );

    expect(screen.getByText('Switching user')).toBeTruthy();
    expect(screen.getByText('Could not switch demo user.')).toBeTruthy();
    expect(screen.getByText('Connection lost')).toBeTruthy();
  });
});
