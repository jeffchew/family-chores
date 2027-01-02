// Tests for useActiveKids in ViewAsKid.tsx (ADR 0007): which people a parent can preview.
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Person } from '../../../src/web/api';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: apiMock,
}));

import { useActiveKids } from '../../../src/web/views/people/ViewAsKid';

function person(over: Partial<Person> & Pick<Person, 'id' | 'displayName'>): Person {
  return {
    role: 'kid',
    email: `${over.displayName.toLowerCase()}@example.com`,
    active: true,
    avatarVersion: null,
    ...over,
  };
}

beforeEach(() => {
  apiMock.mockReset();
});

describe('useActiveKids', () => {
  it('keeps only active kids, in server order, with just what the preview needs', async () => {
    apiMock.mockResolvedValue({
      people: [
        person({ id: 1, displayName: 'Alex', role: 'parent' }),
        person({ id: 2, displayName: 'Maya', avatarVersion: 5 }),
        person({ id: 3, displayName: 'Old Kid', active: false }),
        person({ id: 4, displayName: 'Leo' }),
      ],
    });
    const { result } = renderHook(() => useActiveKids(true, 'home'));
    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(result.current).toEqual([
      { id: 2, displayName: 'Maya', avatarVersion: 5 },
      { id: 4, displayName: 'Leo', avatarVersion: null },
    ]);
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/admin/people');
  });

  it('does not ask the server for a kid, and returns nobody', () => {
    const { result } = renderHook(() => useActiveKids(false, 'home'));
    expect(result.current).toEqual([]);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('is empty when the server refuses or is unreachable', async () => {
    apiMock.mockRejectedValue(new ApiError(403, 'forbidden'));
    const { result } = renderHook(() => useActiveKids(true, 'home'));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual([]);
  });

  it('reads again when the reload key changes, so a new picture shows up', async () => {
    apiMock.mockResolvedValueOnce({
      people: [person({ id: 2, displayName: 'Maya', avatarVersion: null })],
    });
    const { result, rerender } = renderHook(({ page }) => useActiveKids(true, page), {
      initialProps: { page: 'home' },
    });
    await waitFor(() => expect(result.current[0]?.avatarVersion).toBeNull());

    apiMock.mockResolvedValueOnce({
      people: [person({ id: 2, displayName: 'Maya', avatarVersion: 9 })],
    });
    rerender({ page: 'people' });
    await waitFor(() => expect(result.current[0]?.avatarVersion).toBe(9));
    expect(apiMock).toHaveBeenCalledTimes(2);
  });

  it('clears the list when turned off', async () => {
    apiMock.mockResolvedValue({ people: [person({ id: 2, displayName: 'Maya' })] });
    const { result, rerender } = renderHook(({ on }) => useActiveKids(on, 'home'), {
      initialProps: { on: true },
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    rerender({ on: false });
    await waitFor(() => expect(result.current).toEqual([]));
  });

  it('ignores a slow older answer once a newer read has been made', async () => {
    let resolveOld: (v: unknown) => void = () => {};
    apiMock.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    apiMock.mockResolvedValueOnce({ people: [person({ id: 4, displayName: 'Leo' })] });
    const { result, rerender } = renderHook(({ page }) => useActiveKids(true, page), {
      initialProps: { page: 'home' },
    });
    rerender({ page: 'people' });
    await waitFor(() => expect(result.current.map((k) => k.displayName)).toEqual(['Leo']));
    resolveOld({ people: [person({ id: 2, displayName: 'Maya' })] });
    await Promise.resolve();
    expect(result.current.map((k) => k.displayName)).toEqual(['Leo']);
  });
});
