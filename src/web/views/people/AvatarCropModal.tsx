// Crop step of changing a profile image. Permanent (ADR 0026).
// Why it exists: a picked photo is rarely square. The person drags and zooms inside a round
// window, and what they see in it is exactly what is saved: the picture is cut to a perfect
// square on the device, shrunk to 256 by 256 pixels and sent as a small WebP (JPEG where the
// browser cannot make WebP). Cropping here means the Worker never has to handle large photos.
// Run by: useAvatarEditor (AvatarEditor.tsx), for My settings and for People.

import { useCallback, useEffect, useState } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import { InlineNotification, Modal, Slider } from '@carbon/react';
import { uploadAvatar } from '../../api';

// Side of the saved square. A round 256 pixel picture stays sharp at the largest size shown (xl).
const OUTPUT_SIZE = 256;

// Draws the chosen square of the photo onto a canvas and encodes it. Tries WebP first, since it is
// smallest, then JPEG for browsers that cannot encode WebP (toBlob then answers with PNG).
async function cropToBlob(src: string, area: Area): Promise<Blob> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_SIZE;
  canvas.height = OUTPUT_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no_canvas');
  ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));
    if (blob && blob.type === type) return blob;
  }
  throw new Error('no_encoder');
}

/**
 * Shows `file` in a round crop window. Save crops it and sends it to `uploadPath`, then calls
 * `onDone` with the new picture version. Cancel calls `onClose` and changes nothing.
 */
export function AvatarCropModal({
  file,
  uploadPath,
  onClose,
  onDone,
}: {
  file: File;
  uploadPath: string;
  onClose: () => void;
  onDone: (version: number) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  // The square the person has chosen, in pixels of the original photo.
  const [area, setArea] = useState<Area | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Gives the file a temporary address for the cropper to show, and frees it afterwards.
  useEffect(() => {
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const onCropComplete = useCallback((_: Area, pixels: Area) => setArea(pixels), []);

  async function save() {
    if (!src || !area) return;
    setSaving(true);
    setError(null);
    let blob: Blob;
    try {
      blob = await cropToBlob(src, area);
    } catch {
      setError('That file could not be used as a picture. Try a JPEG, PNG or WebP image.');
      setSaving(false);
      return;
    }
    try {
      onDone(await uploadAvatar(uploadPath, blob));
    } catch {
      setError('Could not save the picture. Try again.');
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      modalHeading="Crop picture"
      primaryButtonText={saving ? 'Saving' : 'Save picture'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={saving || !area}
      onRequestClose={onClose}
      onRequestSubmit={() => void save()}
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
      <div className="avatar-crop">
        {src && (
          <Cropper
            image={src}
            crop={crop}
            zoom={zoom}
            aspect={1}
            cropShape="round"
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={onCropComplete}
          />
        )}
      </div>
      <Slider
        id="avatar-zoom"
        labelText="Zoom"
        min={1}
        max={3}
        step={0.05}
        value={zoom}
        hideTextInput
        onChange={({ value }) => setZoom(value)}
      />
    </Modal>
  );
}
