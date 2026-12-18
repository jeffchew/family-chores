// "Change picture" and "Remove picture" buttons. Permanent (ADR 0026).
// Why it exists: a file input cannot be styled, so a Carbon button opens a hidden one. My settings
// and the People cards both need the same two buttons, and this keeps the file-type list and the
// "choose the same file twice" fix in one place.
// Run by: MySettings.tsx and People.tsx, together with useAvatarEditor.

import { useRef } from 'react';
import { Button } from '@carbon/react';

/** Opens the file chooser (images only) and hands the chosen file to `onFile`. */
export function AvatarPicker({
  hasPicture,
  onFile,
  onRemove,
  size = 'md',
  kind = 'tertiary',
  idPrefix,
}: {
  hasPicture: boolean;
  onFile: (file: File) => void;
  onRemove: () => void;
  size?: 'sm' | 'md';
  kind?: 'tertiary' | 'ghost';
  // Unique per place on the page, so each button has its own accessible name from its context.
  idPrefix: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        id={`${idPrefix}-file`}
        className="avatar-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Clearing the value lets the same file be chosen again after a cancel.
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
      <Button kind={kind} size={size} onClick={() => input.current?.click()}>
        {hasPicture ? 'Change picture' : 'Add picture'}
      </Button>
      {hasPicture && (
        <Button kind="ghost" size={size} onClick={onRemove}>
          Remove picture
        </Button>
      )}
    </>
  );
}
