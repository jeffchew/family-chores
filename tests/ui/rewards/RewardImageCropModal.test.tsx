// Tests for the reward photo crop and fit step (src/web/views/RewardImageCropModal.tsx), rendered in
// happy-dom (ADR 0039). Nothing here touches the network. The cropper library and the canvas are
// stand-ins (see canvasStub.ts) because happy-dom has no layout or canvas. They protect what is
// uploaded later: a chosen square or a letterboxed whole photo is drawn on white, it is made
// smaller step by step until it is under the server's 100 KB cap, WebP is tried before JPEG, a photo
// that never fits or cannot be read says why and sends nothing, and Cancel hands back nothing.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blobOf, stubCanvas, stubImage, stubObjectUrls } from '../canvasStub';

const mocks = vi.hoisted(() => ({
  cropper: null as null | {
    image: string;
    aspect: number;
    cropShape: string;
    zoom: number;
  },
}));

vi.mock('react-easy-crop', () => ({
  default: (props: {
    image: string;
    aspect: number;
    cropShape: string;
    zoom: number;
    onCropComplete: (a: unknown, pixels: unknown) => void;
  }) => {
    mocks.cropper = props;
    return (
      <button
        type="button"
        onClick={() => props.onCropComplete({}, { x: 10, y: 20, width: 300, height: 300 })}
      >
        Choose area
      </button>
    );
  },
}));

import { RewardImageCropModal } from '../../../src/web/views/rewards/RewardImageCropModal';

const CAP = 100 * 1024;
const TOO_LARGE = 'That image is still too large after compression. Try a simpler image.';
const UNUSABLE = 'That file could not be used as a photo. Try a JPEG, PNG, or WebP image.';

let canvas: ReturnType<typeof stubCanvas>;
let image: ReturnType<typeof stubImage>;
let urls: ReturnType<typeof stubObjectUrls>;

const user = () => userEvent.setup();
const use = () => screen.getByRole('button', { name: /^(Use photo|Preparing…)$/ });
const mode = (name: string) => screen.getByRole('tab', { name });

function show(file = new File(['x'], 'toy.png', { type: 'image/png' })) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  const result = render(<RewardImageCropModal file={file} onClose={onClose} onDone={onDone} />);
  return { ...result, onClose, onDone, file };
}

async function useChosenSquare(u: ReturnType<typeof user>) {
  await u.click(screen.getByRole('button', { name: 'Choose area' }));
  await u.click(use());
}

async function useWholeImage(u: ReturnType<typeof user>) {
  await u.click(mode('Fit whole image'));
  await u.click(use());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cropper = null;
  canvas = stubCanvas();
  image = stubImage();
  urls = stubObjectUrls();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Reward photo modal window', () => {
  it('starts on a square crop of the picked photo, and gives the photo an address of its own', async () => {
    const { file } = show();
    expect(urls.created).toEqual([file]);
    await waitFor(() => expect(mocks.cropper?.image).toBe('blob:fake-1'));
    expect(mocks.cropper!.aspect).toBe(1);
    expect(mocks.cropper!.cropShape).toBe('rect');
    expect(mode('Crop square').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByAltText('Fit preview')).toBeNull();
  });

  it('frees the address when it closes', async () => {
    const { unmount } = show();
    await waitFor(() => expect(mocks.cropper?.image).toBe('blob:fake-1'));
    unmount();
    expect(urls.revoked).toEqual(['blob:fake-1']);
  });

  it('cannot be used until an area is chosen, when cropping', async () => {
    const u = user();
    show();
    expect(use().hasAttribute('disabled')).toBe(true);
    await u.click(use());
    expect(canvas.encodes).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Choose area' }));
    expect(use().hasAttribute('disabled')).toBe(false);
  });

  it('shows the whole photo, and can be used at once, when fitting', async () => {
    const u = user();
    show();
    await u.click(mode('Fit whole image'));
    expect(mode('Fit whole image').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByAltText('Fit preview').getAttribute('src')).toBe('blob:fake-1');
    expect(screen.queryByRole('button', { name: 'Choose area' })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(use().hasAttribute('disabled')).toBe(false);
  });

  it('keeps the chosen area when switching to fit and back', async () => {
    const u = user();
    show();
    await u.click(screen.getByRole('button', { name: 'Choose area' }));
    await u.click(mode('Fit whole image'));
    await u.click(mode('Crop square'));
    expect(use().hasAttribute('disabled')).toBe(false);
  });

  it('closes without a photo when Cancel is pressed', async () => {
    const u = user();
    const { onClose, onDone } = show();
    await u.click(screen.getByRole('button', { name: 'Choose area' }));
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(canvas.encodes).toHaveLength(0);
  });
});

describe('Reward photo modal crop', () => {
  it('draws the chosen square on white at 384 by 384 and hands back a WebP', async () => {
    const u = user();
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.fills).toEqual(['#ffffff']);
    expect(canvas.ctx.fillRect).toHaveBeenCalledWith(0, 0, 384, 384);
    expect(canvas.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(canvas.ctx.drawImage.mock.calls[0]!.slice(1)).toEqual([
      10, 20, 300, 300, 0, 0, 384, 384,
    ]);
    expect(canvas.encodes).toEqual([
      { type: 'image/webp', quality: 0.85, width: 384, height: 384 },
    ]);
    expect(image.sources).toEqual(['blob:fake-1']);
    const blob = onDone.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe('image/webp');
    expect(blob.size).toBeLessThanOrEqual(CAP);
  });

  it('shows preparing, and turns the button off, while the photo is made', async () => {
    const u = user();
    let finish: BlobCallback = () => {};
    // Hold the first encode open until the test lets it go.
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(((cb: BlobCallback) => {
      finish = cb;
    }) as never);
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(use().textContent).toBe('Preparing…'));
    expect(use().hasAttribute('disabled')).toBe(true);
    await u.click(use());
    finish(blobOf('image/webp', 1000));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.ctx.drawImage).toHaveBeenCalledTimes(1);
  });
});

describe('Reward photo modal fit', () => {
  it('centers a wide photo with bars above and below, on white', async () => {
    const u = user();
    image.width = 800;
    image.height = 400;
    const { onDone } = show();
    await useWholeImage(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.fills).toEqual(['#ffffff']);
    expect(canvas.ctx.drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 800, 400, 0, 96, 384, 192]);
  });

  it('centers a tall photo with bars at the sides', async () => {
    const u = user();
    image.width = 400;
    image.height = 800;
    const { onDone } = show();
    await useWholeImage(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.ctx.drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 400, 800, 96, 0, 192, 384]);
  });

  it('fills the square with a square photo', async () => {
    const u = user();
    image.width = 500;
    image.height = 500;
    const { onDone } = show();
    await useWholeImage(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.ctx.drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 500, 500, 0, 0, 384, 384]);
  });
});

describe('Reward photo modal size cap', () => {
  const big = (type: string) => blobOf(type, CAP + 1);

  it('keeps a photo that is exactly at the cap, on the first try', async () => {
    const u = user();
    canvas.encode = (type) => blobOf(type, CAP);
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.encodes).toHaveLength(1);
  });

  it('tries again smaller and with more compression until it fits, in order', async () => {
    const u = user();
    canvas.encode = (type, _quality, n) => (n < 3 ? big(type) : blobOf(type, 5000));
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.encodes).toEqual([
      { type: 'image/webp', quality: 0.85, width: 384, height: 384 },
      { type: 'image/webp', quality: 0.72, width: 384, height: 384 },
      { type: 'image/webp', quality: 0.8, width: 256, height: 256 },
    ]);
    expect((onDone.mock.calls[0]![0] as Blob).size).toBe(5000);
    // Every try draws the same area again, at the size of that try.
    expect(canvas.ctx.drawImage.mock.calls.map((c) => c.slice(1))).toEqual([
      [10, 20, 300, 300, 0, 0, 384, 384],
      [10, 20, 300, 300, 0, 0, 384, 384],
      [10, 20, 300, 300, 0, 0, 256, 256],
    ]);
  });

  it('reaches the smallest and most compressed try before giving up', async () => {
    const u = user();
    canvas.encode = (type, _quality, n) => (n < 4 ? big(type) : blobOf(type, 5000));
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.encodes.at(-1)).toEqual({
      type: 'image/webp',
      quality: 0.65,
      width: 256,
      height: 256,
    });
  });

  it('says the photo is still too large, and hands back nothing, when no try fits', async () => {
    const u = user();
    canvas.encode = (type) => big(type);
    const { onDone } = show();
    await useChosenSquare(u);
    expect(await screen.findByText(TOO_LARGE)).toBeTruthy();
    expect(canvas.encodes).toHaveLength(4);
    expect(onDone).not.toHaveBeenCalled();
    expect(use().textContent).toBe('Use photo');
    expect(use().hasAttribute('disabled')).toBe(false);
  });

  it('clears the message and tries again when the person presses Use photo again', async () => {
    const u = user();
    canvas.encode = (type) => big(type);
    const { onDone } = show();
    await useChosenSquare(u);
    await screen.findByText(TOO_LARGE);
    canvas.encode = (type) => blobOf(type, 1000);
    await u.click(use());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(TOO_LARGE)).toBeNull();
  });
});

describe('Reward photo modal encoders and unreadable files', () => {
  it('falls back to JPEG when the browser answers a WebP request with something else', async () => {
    const u = user();
    canvas.encode = (type) => blobOf(type === 'image/webp' ? 'image/png' : type, 500);
    const { onDone } = show();
    await useChosenSquare(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.encodes.slice(0, 2).map((e) => e.type)).toEqual(['image/webp', 'image/jpeg']);
    expect((onDone.mock.calls[0]![0] as Blob).type).toBe('image/jpeg');
  });

  it('says the file could not be used when neither WebP nor JPEG can be made', async () => {
    const u = user();
    canvas.encode = () => null;
    const { onDone } = show();
    await useChosenSquare(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(use().hasAttribute('disabled')).toBe(false);
  });

  it('says the file could not be used when the image cannot be read', async () => {
    const u = user();
    image.decodeFails = true;
    const { onDone } = show();
    await useChosenSquare(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(canvas.encodes).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('says the file could not be used when the browser has no canvas', async () => {
    const u = user();
    canvas.context = false;
    const { onDone } = show();
    await useChosenSquare(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });
});
