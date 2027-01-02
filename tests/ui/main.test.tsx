// Tests for the browser entry point (src/web/main.tsx), rendered in happy-dom (ADR 0039). The app
// itself is replaced by a small page, since it has its own tests and would read the network. They
// protect the two things main.tsx decides: the app is mounted into #root and wrapped in the error
// boundary (so a crash shows the recovery screen, not a blank page), and a missing #root fails
// loudly instead of rendering nothing.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ explode: false }));

vi.mock('../../src/web/App', () => ({
  App: () => {
    if (mocks.explode) throw new Error('app crashed');
    return <p>the app</p>;
  },
}));
vi.mock('../../src/web/offline/swRecovery', () => ({
  checkForWaitingUpdate: vi.fn().mockResolvedValue(undefined),
  reloadWithLatestBuild: vi.fn().mockReturnValue(new Promise(() => {})),
}));

/** Loads main.tsx afresh, since it does its work when it is first imported. */
async function boot() {
  vi.resetModules();
  await import('../../src/web/main');
}

beforeEach(() => {
  mocks.explode = false;
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Browser entry point', () => {
  it('mounts the app into #root', async () => {
    await boot();
    expect(await screen.findByText('the app')).toBeTruthy();
    expect(document.getElementById('root')!.textContent).toContain('the app');
  });

  it('shows the recovery screen, not a blank page, when the app crashes', async () => {
    // React logs every caught render error. It is expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.explode = true;
    await boot();
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy(),
    );
    expect(screen.queryByText('the app')).toBeNull();
  });

  it('fails loudly when the page has no #root', async () => {
    document.body.innerHTML = '';
    await expect(boot()).rejects.toThrow('Missing #root element');
  });
});
