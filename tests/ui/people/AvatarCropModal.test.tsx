// Tests for the profile picture crop step (src/web/views/AvatarCropModal.tsx), rendered in happy-dom
// (ADR 0039). Only the network (`uploadAvatar`) is replaced. The cropper library and the canvas are
// stand-ins (see canvasStub.ts) because happy-dom has no layout or canvas. They protect what is
// saved: the chosen square is drawn at 256 by 256, WebP is tried before JPEG, the picture goes to
// the path the caller gave and the new version is handed back, Cancel saves nothing, and a failed
// save says why and can be tried again.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blobOf, stubCanvas, stubImage, stubObjectUrls } from '../canvasStub';

const mocks = vi.hoisted(() => ({
  uploadAvatar: vi.fn(),
  cropper: null as null | {
    image: string;
    aspect: number;
    cropShape: string;
    zoom: number;
    onZoomChange: (z: number) => void;
    onCropComplete: (a: unknown, pixels: unknown) => void;
  },
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  uploadAvatar: mocks.uploadAvatar,
}));
vi.mock('react-easy-crop', () => ({
  default: (props: NonNullable<typeof mocks.cropper>) => {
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

import { ApiError } from '../../../src/web/api';
import { AvatarCropModal } from '../../../src/web/views/people/AvatarCropModal';

const PATH = '/api/me/avatar';
const AREA = [10, 20, 300, 300];

let canvas: ReturnType<typeof stubCanvas>;
let image: ReturnType<typeof stubImage>;
let urls: ReturnType<typeof stubObjectUrls>;

const user = () => userEvent.setup();
const save = () => screen.getByRole('button', { name: /^(Save picture|Saving)$/ });

function show(file = new File(['x'], 'me.png', { type: 'image/png' })) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  const result = render(
    <AvatarCropModal file={file} uploadPath={PATH} onClose={onClose} onDone={onDone} />,
  );
  return { ...result, onClose, onDone, file };
}

/** Picks an area, then presses Save picture. */
async function saveChosenArea(u: ReturnType<typeof user>) {
  await u.click(screen.getByRole('button', { name: 'Choose area' }));
  await u.click(save());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cropper = null;
  canvas = stubCanvas();
  image = stubImage();
  urls = stubObjectUrls();
  mocks.uploadAvatar.mockResolvedValue(4);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Avatar crop modal window', () => {
  it('shows the picked photo in a square, round window, and gives it an address of its own', async () => {
    const { file } = show();
    expect(urls.created).toEqual([file]);
    await waitFor(() => expect(mocks.cropper?.image).toBe('blob:fake-1'));
    expect(mocks.cropper!.aspect).toBe(1);
    expect(mocks.cropper!.cropShape).toBe('round');
  });

  it('frees the address when it closes, and takes a new one for a new photo', async () => {
    const first = new File(['a'], 'a.png', { type: 'image/png' });
    const second = new File(['b'], 'b.png', { type: 'image/png' });
    const onClose = vi.fn();
    const onDone = vi.fn();
    const { rerender, unmount } = render(
      <AvatarCropModal file={first} uploadPath={PATH} onClose={onClose} onDone={onDone} />,
    );
    rerender(<AvatarCropModal file={second} uploadPath={PATH} onClose={onClose} onDone={onDone} />);
    await waitFor(() => expect(mocks.cropper?.image).toBe('blob:fake-2'));
    expect(urls.revoked).toEqual(['blob:fake-1']);
    unmount();
    expect(urls.revoked).toEqual(['blob:fake-1', 'blob:fake-2']);
  });

  it('cannot save until an area is chosen', async () => {
    const u = user();
    show();
    expect(save().hasAttribute('disabled')).toBe(true);
    await u.click(save());
    expect(mocks.uploadAvatar).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: 'Choose area' }));
    expect(save().hasAttribute('disabled')).toBe(false);
  });

  it('starts zoomed out, and follows the zoom the cropper reports and the slider', async () => {
    const u = user();
    show();
    const slider = screen.getByRole('slider');
    expect(slider.getAttribute('aria-valuenow')).toBe('1');
    expect(mocks.cropper!.zoom).toBe(1);
    await u.click(slider);
    await u.keyboard('{ArrowRight}');
    await waitFor(() => expect(mocks.cropper!.zoom).toBeGreaterThan(1));
    expect(Number(slider.getAttribute('aria-valuenow'))).toBe(mocks.cropper!.zoom);
  });
});

describe('Avatar crop modal cancel', () => {
  it('closes without saving when Cancel is pressed', async () => {
    const u = user();
    const { onClose, onDone } = show();
    await u.click(screen.getByRole('button', { name: 'Choose area' }));
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(mocks.uploadAvatar).not.toHaveBeenCalled();
    expect(canvas.encodes).toHaveLength(0);
  });
});

describe('Avatar crop modal save', () => {
  it('draws the chosen square at 256 by 256 and sends it as WebP to the path it was given', async () => {
    const u = user();
    const { onDone } = show();
    await saveChosenArea(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(canvas.ctx.drawImage.mock.calls[0]!.slice(1)).toEqual([...AREA, 0, 0, 256, 256]);
    expect(canvas.encodes).toEqual([
      { type: 'image/webp', quality: 0.85, width: 256, height: 256 },
    ]);
    expect(image.sources).toEqual(['blob:fake-1']);
    expect(mocks.uploadAvatar).toHaveBeenCalledTimes(1);
    const [path, blob] = mocks.uploadAvatar.mock.calls[0]!;
    expect(path).toBe(PATH);
    expect((blob as Blob).type).toBe('image/webp');
  });

  it('hands back the new picture version', async () => {
    const u = user();
    mocks.uploadAvatar.mockResolvedValue(17);
    const { onDone } = show();
    await saveChosenArea(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(17));
  });

  it('falls back to JPEG when the browser answers a WebP request with something else', async () => {
    const u = user();
    canvas.encode = (type) => blobOf(type === 'image/webp' ? 'image/png' : type, 500);
    const { onDone } = show();
    await saveChosenArea(u);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(canvas.encodes.map((e) => e.type)).toEqual(['image/webp', 'image/jpeg']);
    expect((mocks.uploadAvatar.mock.calls[0]![1] as Blob).type).toBe('image/jpeg');
  });

  it('shows saving, turns the button off, and sends once, while the upload is in flight', async () => {
    const u = user();
    let finish: (v: number) => void = () => {};
    mocks.uploadAvatar.mockReturnValue(new Promise<number>((resolve) => (finish = resolve)));
    const { onDone } = show();
    await saveChosenArea(u);
    await waitFor(() => expect(save().textContent).toBe('Saving'));
    expect(save().hasAttribute('disabled')).toBe(true);
    await u.click(save());
    expect(mocks.uploadAvatar).toHaveBeenCalledTimes(1);
    finish(5);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(5));
  });
});

describe('Avatar crop modal errors', () => {
  const SERVER = 'Could not save the picture. Try again.';
  const UNUSABLE = 'That file could not be used as a picture. Try a JPEG, PNG or WebP image.';

  it('says the picture could not be saved when the server refuses it, and lets the person try again', async () => {
    const u = user();
    mocks.uploadAvatar.mockRejectedValueOnce(new ApiError(500, 'server_error'));
    const { onDone } = show();
    await saveChosenArea(u);
    expect(await screen.findByText(SERVER)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(save().textContent).toBe('Save picture');
    expect(save().hasAttribute('disabled')).toBe(false);

    await u.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(4));
    expect(mocks.uploadAvatar).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(SERVER)).toBeNull();
  });

  it('says the picture could not be saved (not invalid image) when the upload hits a network error', async () => {
    const u = user();
    mocks.uploadAvatar.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { onDone } = show();
    await saveChosenArea(u);
    expect(await screen.findByText(SERVER)).toBeTruthy();
    expect(screen.queryByText(UNUSABLE)).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('says the file could not be used, and sends nothing, when the image cannot be read', async () => {
    const u = user();
    image.decodeFails = true;
    const { onDone } = show();
    await saveChosenArea(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(mocks.uploadAvatar).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(save().hasAttribute('disabled')).toBe(false);
  });

  it('says the file could not be used when the browser has no canvas', async () => {
    const u = user();
    canvas.context = false;
    show();
    await saveChosenArea(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(mocks.uploadAvatar).not.toHaveBeenCalled();
  });

  it('says the file could not be used when neither WebP nor JPEG can be made', async () => {
    const u = user();
    canvas.encode = () => null;
    show();
    await saveChosenArea(u);
    expect(await screen.findByText(UNUSABLE)).toBeTruthy();
    expect(canvas.encodes.map((e) => e.type)).toEqual(['image/webp', 'image/jpeg']);
    expect(mocks.uploadAvatar).not.toHaveBeenCalled();
  });
});
