// Shared logic for changing or removing a profile image. Permanent (ADR 0026).
// Why a hook: My settings (your own picture) and People (a parent setting a kid's) both need the
// same flow, pick a file, crop it, save it, or remove it. The two screens differ only in which
// URL the picture goes to and what they do afterwards, so both are passed in.
// Run by: MySettings.tsx and People.tsx.

import { lazy, Suspense, useState, type ReactNode } from 'react';
import { InlineLoading } from '@carbon/react';
import { api } from '../../api';
import { LazyViewErrorBoundary } from '../../components/AppErrorBoundary';

// Lazy-loaded so `react-easy-crop` only downloads when someone picks an image to crop.
const AvatarCropModal = lazy(() =>
  import('./AvatarCropModal').then((m) => ({ default: m.AvatarCropModal })),
);

/**
 * Returns `choose(file, path)` to start cropping a picked file, `remove(path)` to delete a
 * picture, `error` for a failed removal, and `modal`, the crop dialog to render (null when none
 * is open). `onChanged` runs after a save (with the new version) or a removal (with null).
 */
export function useAvatarEditor(onChanged: (version: number | null) => void): {
  choose: (file: File, path: string) => void;
  remove: (path: string) => Promise<void>;
  error: string | null;
  modal: ReactNode;
} {
  const [picked, setPicked] = useState<{ file: File; path: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(path: string) {
    setError(null);
    try {
      await api('DELETE', path);
      onChanged(null);
    } catch {
      setError('Could not remove the picture. Try again.');
    }
  }

  const modal = picked ? (
    <LazyViewErrorBoundary
      title="Could not open picture cropper."
      offlineTitle="Editing a picture needs a connection."
      backLabel="Close"
      onBack={() => setPicked(null)}
    >
      <Suspense fallback={<InlineLoading description="Opening cropper" />}>
        <AvatarCropModal
          file={picked.file}
          uploadPath={picked.path}
          onClose={() => setPicked(null)}
          onDone={(version) => {
            setPicked(null);
            onChanged(version);
          }}
        />
      </Suspense>
    </LazyViewErrorBoundary>
  ) : null;

  return {
    choose: (file, path) => {
      setError(null);
      setPicked({ file, path });
    },
    remove,
    error,
    modal,
  };
}
