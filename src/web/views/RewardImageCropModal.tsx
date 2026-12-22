// Crop and fit step for attaching a photo to a reward (ADR 0044, Issue #55). Permanent.
// Why it exists: product photos copied from retailers or picked from a phone vary wildly in aspect
// ratio and resolution. Parents can either drag/zoom a square crop or choose "Fit whole image" so
// wide or tall product shots are framed intact without clipping. The photo is compressed on the
// device into a small WebP (or JPEG fallback) under 100 KB before upload, keeping D1 storage tiny.
// Run by: RewardPanel.tsx (lazy-loaded so `react-easy-crop` never enters the entry boot bundle).

import { useCallback, useEffect, useState } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import { ContentSwitcher, InlineNotification, Modal, Slider, Switch } from '@carbon/react';

// Server enforces a strict 100 KB cap (MAX_REWARD_IMAGE_BYTES). Step down quality/size so busy
// product photos always encode cleanly underneath it.
const MAX_OUTPUT_BYTES = 100 * 1024;
const ENCODE_LADDER: ReadonlyArray<{ size: number; quality: number }> = [
  { size: 384, quality: 0.85 },
  { size: 384, quality: 0.72 },
  { size: 256, quality: 0.8 },
  { size: 256, quality: 0.65 },
];

type FrameMode = 'crop' | 'fit';

// Encodes the canvas as WebP (smallest) or JPEG fallback, returning null if neither encoder works.
async function encodeCanvas(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    if (blob && blob.type === type) return blob;
  }
  return null;
}

// Renders either the cropped square or the letterboxed whole image at increasing compression until
// the encoded blob fits within the 100 KB D1 storage cap.
async function renderRewardBlob(src: string, mode: FrameMode, area: Area | null): Promise<Blob> {
  const img = new Image();
  img.src = src;
  await img.decode();

  let lastBlob: Blob | null = null;
  for (const step of ENCODE_LADDER) {
    const canvas = document.createElement('canvas');
    canvas.width = step.size;
    canvas.height = step.size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no_canvas');

    // Fill with white behind transparent PNGs and letterboxed "Fit whole image" product shots.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, step.size, step.size);

    if (mode === 'crop' && area) {
      ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, step.size, step.size);
    } else {
      const scale = Math.min(step.size / img.naturalWidth, step.size / img.naturalHeight);
      const drawW = Math.round(img.naturalWidth * scale);
      const drawH = Math.round(img.naturalHeight * scale);
      const dx = Math.round((step.size - drawW) / 2);
      const dy = Math.round((step.size - drawH) / 2);
      ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, dx, dy, drawW, drawH);
    }

    const blob = await encodeCanvas(canvas, step.quality);
    if (!blob) throw new Error('no_encoder');
    lastBlob = blob;
    if (blob.size <= MAX_OUTPUT_BYTES) return blob;
  }

  if (lastBlob && lastBlob.size <= MAX_OUTPUT_BYTES) return lastBlob;
  throw new Error('too_large');
}

/**
 * Lets a parent crop or fit a picked/pasted reward image, compresses it client-side to WebP/JPEG
 * under 100 KB, and passes the resulting Blob back via `onDone`.
 */
export function RewardImageCropModal({
  file,
  onClose,
  onDone,
}: {
  file: File;
  onClose: () => void;
  onDone: (blob: Blob) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [mode, setMode] = useState<FrameMode>('crop');
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<Area | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const onCropComplete = useCallback((_: Area, pixels: Area) => setArea(pixels), []);

  async function confirm() {
    if (!src || (mode === 'crop' && !area)) return;
    setProcessing(true);
    setError(null);
    try {
      const blob = await renderRewardBlob(src, mode, area);
      onDone(blob);
    } catch (err) {
      const msg =
        err instanceof Error && err.message === 'too_large'
          ? 'That image is still too large after compression. Try a simpler image.'
          : 'That file could not be used as a photo. Try a JPEG, PNG, or WebP image.';
      setError(msg);
      setProcessing(false);
    }
  }

  const ready = src !== null && (mode === 'fit' || area !== null);

  return (
    <Modal
      open
      size="sm"
      modalHeading="Adjust reward photo"
      primaryButtonText={processing ? 'Preparing…' : 'Use photo'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={processing || !ready}
      onRequestClose={onClose}
      onRequestSubmit={() => void confirm()}
    >
      {error && (
        <InlineNotification
          className="adjust-error"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}
      <ContentSwitcher
        className="reward-crop-switcher"
        size="sm"
        selectedIndex={mode === 'crop' ? 0 : 1}
        onChange={({ index }) => setMode(index === 0 ? 'crop' : 'fit')}
      >
        <Switch name="crop" text="Crop square" />
        <Switch name="fit" text="Fit whole image" />
      </ContentSwitcher>

      {mode === 'crop' ? (
        <>
          <div className="avatar-crop">
            {src && (
              <Cropper
                image={src}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="rect"
                showGrid
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={onCropComplete}
              />
            )}
          </div>
          <Slider
            id="reward-photo-zoom"
            labelText="Zoom"
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            hideTextInput
            onChange={({ value }) => setZoom(value)}
          />
        </>
      ) : (
        <div className="reward-fit-preview">
          {src && <img className="reward-fit-img" src={src} alt="Fit preview" />}
        </div>
      )}
    </Modal>
  );
}
