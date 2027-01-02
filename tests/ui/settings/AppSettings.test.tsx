// Tests for AppSettings.tsx: the parent's App settings page and its API status tag. The family
// switch under it has its own tests (HouseholdSettings.test.tsx), so only `api` is faked here.
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
}));

import { AppSettings, type ApiStatus } from '../../../src/web/views/settings/AppSettings';

beforeEach(() => {
  mocks.api.mockReset();
  mocks.api.mockResolvedValue({ autoApproveTransfers: false });
});

const tag = () => document.querySelector('.app-status') as HTMLElement;

describe('AppSettings', () => {
  it('shows the page heading and the family switch', async () => {
    render(<AppSettings status="online" />);
    expect(screen.getByRole('heading', { name: 'App settings' })).toBeTruthy();
    expect(await screen.findByRole('switch')).toBeTruthy();
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/admin/settings');
  });

  it('shows the API as green only when it is online', async () => {
    render(<AppSettings status="online" />);
    await screen.findByRole('switch');
    expect(tag().textContent).toBe('API online');
    expect(tag().className).toContain('cds--tag--green');
  });

  it.each<ApiStatus>(['offline', 'checking'])(
    'shows the API as %s, and not green',
    async (status) => {
      render(<AppSettings status={status} />);
      await screen.findByRole('switch');
      expect(tag().textContent).toBe(`API ${status}`);
      expect(tag().className).not.toContain('cds--tag--green');
      expect(tag().className).toContain('cds--tag--gray');
    },
  );
});
