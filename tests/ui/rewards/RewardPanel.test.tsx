// Tests for the reward form (src/web/views/RewardPanel.tsx), rendered in happy-dom (ADR 0039,
// ADR 0044). Only the network calls and the lazy cropper modal are stubbed so the panel's
// validation, one-time mode, price cap, file picker, clipboard paste, and photo upload/removal
// flows run for real.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person, Reward } from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  uploadRewardImage: vi.fn(),
  deleteRewardImage: vi.fn(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
  uploadRewardImage: mocks.uploadRewardImage,
  deleteRewardImage: mocks.deleteRewardImage,
}));

vi.mock('../../../src/web/views/rewards/RewardImageCropModal', () => ({
  RewardImageCropModal: (props: {
    file: File;
    onClose: () => void;
    onDone: (blob: Blob) => void;
  }) => (
    <div role="dialog" aria-label="Mock photo cropper">
      <span>{`cropping ${props.file.name}`}</span>
      <button
        type="button"
        onClick={() => props.onDone(new Blob(['webp-bytes'], { type: 'image/webp' }))}
      >
        confirm crop
      </button>
      <button type="button" onClick={props.onClose}>
        cancel crop
      </button>
    </div>
  ),
}));

import { RewardPanel } from '../../../src/web/views/rewards/RewardPanel';

const maya: Person = {
  id: 1,
  role: 'kid',
  displayName: 'Maya',
  email: 'maya@example.com',
  active: true,
  avatarVersion: null,
};

function storedReward(over: Partial<Reward> = {}): Reward {
  return {
    id: 12,
    title: 'Nintendo Switch',
    description: '',
    priceCents: 30_000,
    dailyLimit: 1,
    oneTime: true,
    icon: 'game-console',
    imageVersion: 1700000001,
    sound: null,
    kids: [{ id: 1, name: 'Maya' }],
    purchasedBy: [],
    ...over,
  };
}

function renderPanel(reward: Reward | null = null) {
  const fns = { onClose: vi.fn(), onArchive: vi.fn(), onSaved: vi.fn() };
  render(<RewardPanel reward={reward} kids={[maya]} {...fns} />);
  return fns;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({ id: 99 });
  mocks.uploadRewardImage.mockResolvedValue(1700000002);
  mocks.deleteRewardImage.mockResolvedValue(undefined);
});

describe('RewardPanel one-time purchase and price cap', () => {
  it('switches to one-time purchase, hides Times per day, and submits oneTime: true up to $10,000', async () => {
    const u = userEvent.setup();
    const { onSaved } = renderPanel();

    await u.type(screen.getByLabelText('Name'), 'Mountain Bike');
    await u.type(screen.getByLabelText('Custom price in dollars'), '10000.00');
    await u.click(screen.getByRole('tab', { name: 'One-time purchase' }));
    expect(screen.queryByLabelText('Times per day')).toBeNull();
    expect(screen.getByText(/Each assigned kid can buy this once/)).toBeTruthy();

    await u.click(screen.getByRole('button', { name: 'Maya' }));
    await u.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(1));
    expect(mocks.api).toHaveBeenCalledWith('POST', '/api/admin/rewards', {
      title: 'Mountain Bike',
      description: '',
      priceCents: 1_000_000,
      dailyLimit: 1,
      oneTime: true,
      icon: null,
      sound: null,
      kidIds: [1],
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('rejects prices above $10,000.00 before calling the Worker', async () => {
    const u = userEvent.setup();
    renderPanel();

    await u.type(screen.getByLabelText('Name'), 'Rocket Ship');
    await u.type(screen.getByLabelText('Custom price in dollars'), '10000.01');
    await u.click(screen.getByRole('button', { name: 'Maya' }));
    await u.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/The most is \$10,000\.00/)).toBeTruthy();
    expect(mocks.api).not.toHaveBeenCalled();
  });
});

describe('RewardPanel photo upload, clipboard paste, and removal', () => {
  it('opens the cropper on file upload and uploads the compressed photo after creating a reward', async () => {
    const u = userEvent.setup();
    const { onSaved } = renderPanel();

    const fileInput = document.getElementById('reward-photo-file') as HTMLInputElement;
    const file = new File(['png'], 'lego.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText('cropping lego.png')).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'confirm crop' }));
    expect(screen.queryByRole('dialog', { name: 'Mock photo cropper' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Replace photo' })).toBeTruthy();

    await u.type(screen.getByLabelText('Name'), 'LEGO Castle');
    await u.type(screen.getByLabelText('Custom price in dollars'), '75');
    await u.click(screen.getByRole('button', { name: 'Maya' }));
    await u.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.uploadRewardImage).toHaveBeenCalledTimes(1));
    expect(mocks.uploadRewardImage).toHaveBeenCalledWith(99, expect.any(Blob));
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('opens the cropper when an image is pasted via Ctrl+V / Cmd+V', async () => {
    renderPanel();
    const file = new File(['jpg'], 'amazon-item.jpg', { type: 'image/jpeg' });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ kind: 'file', type: 'image/jpeg', getAsFile: () => file }],
        files: [file],
      },
    });
    window.dispatchEvent(pasteEvent);

    expect(await screen.findByText('cropping amazon-item.jpg')).toBeTruthy();
  });

  it('removes an existing saved photo when Remove photo is clicked and saved', async () => {
    const u = userEvent.setup();
    const { onSaved } = renderPanel(storedReward());

    expect(screen.getByAltText('Reward preview')).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(screen.queryByAltText('Reward preview')).toBeNull();

    await u.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.deleteRewardImage).toHaveBeenCalledWith(12));
    expect(mocks.uploadRewardImage).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('hides photo upload controls in demo mode while still saving normal rewards', async () => {
    const u = userEvent.setup();
    const onSaved = vi.fn();
    mocks.api.mockResolvedValue({ id: 99 });

    render(
      <RewardPanel
        reward={null}
        kids={[maya]}
        isDemo
        onClose={vi.fn()}
        onArchive={vi.fn()}
        onSaved={onSaved}
      />,
    );

    expect(screen.getByText('Photo uploads are disabled in demo mode.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Upload photo' })).toBeNull();

    await u.type(screen.getByLabelText('Name'), 'Board game night');
    await u.type(screen.getByLabelText('Custom price in dollars'), '4.00');
    await u.click(screen.getByRole('button', { name: 'Maya' }));
    await u.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.uploadRewardImage).not.toHaveBeenCalled();
  });
});
