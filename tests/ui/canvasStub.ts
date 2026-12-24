// Stand-ins for the browser pieces the photo crop modals draw with (ADR 0039). happy-dom has no
// canvas, cannot decode an image and cannot encode WebP, and none of that is the app's own code, so
// these replace only those browser calls. Everything the modal decides (which area is drawn, how
// small it is made, when it gives up, what it tells the person) still runs for real.
import { vi } from 'vitest';

/** One call to `canvas.toBlob`. */
export interface Encode {
  type: string;
  quality: number;
  width: number;
  height: number;
}

/** A blob of this type and size, as an encoder would hand back. */
export function blobOf(type: string, bytes: number): Blob {
  return new Blob([new Uint8Array(bytes)], { type });
}

/**
 * Replaces `getContext` and `toBlob` on every canvas. Change `stub.encode` to make an encoder
 * answer with a bigger blob, another type, or nothing, and `stub.context` to take the context away.
 */
export function stubCanvas() {
  const stub = {
    context: true,
    fills: [] as string[],
    encodes: [] as Encode[],
    ctx: {
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    },
    /** What the encoder answers for each call. Default: a small blob of the type asked for. */
    encode: ((type: string) => blobOf(type, 1000)) as (
      type: string,
      quality: number,
      encodeNumber: number,
    ) => Blob | null,
  };
  stub.ctx.fillRect.mockImplementation(() => {
    stub.fills.push(stub.ctx.fillStyle);
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
    stub.context ? stub.ctx : null) as unknown as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
    quality?: unknown,
  ) {
    stub.encodes.push({
      type: type ?? '',
      quality: Number(quality),
      width: this.width,
      height: this.height,
    });
    callback(stub.encode(type ?? '', Number(quality), stub.encodes.length));
  });
  return stub;
}

/** Replaces `Image` with one that decodes at once, or fails, and has a size. */
export function stubImage(size: { width: number; height: number } = { width: 800, height: 400 }) {
  const state = { ...size, decodeFails: false, sources: [] as string[] };
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      get naturalWidth() {
        return state.width;
      }
      get naturalHeight() {
        return state.height;
      }
      decode() {
        state.sources.push(this.src);
        return state.decodeFails ? Promise.reject(new Error('bad image')) : Promise.resolve();
      }
    },
  );
  return state;
}

/** Gives each picked file its own address, and records which were freed. */
export function stubObjectUrls() {
  const state = { created: [] as unknown[], revoked: [] as string[] };
  vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => {
    state.created.push(file);
    return `blob:fake-${state.created.length}`;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    state.revoked.push(url);
  });
  return state;
}
