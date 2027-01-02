// The dialog a kid fills in before sending a chore or asking for a reward (ADR 0014, ADR 0019):
// an optional (or required) note, and for a chore with sizes the size to pick above it.
// Why it exists: My chores and the Shop each had their own copy of the same Carbon Modal and note
// box. The note lives in here and the dialog is mounted only while open, so a keystroke re-renders
// the dialog and not the list behind it, and every opening starts empty.
// Run by: MyChores.tsx (SendChoreModal) and Shop.tsx.

import { useState, type ReactNode } from 'react';
import { Modal, Stack, TextArea } from '@carbon/react';

// The longest note a kid can add when sending. Must match the Worker (500).
const COMMENT_MAX = 500;

export function ComposeNoteModal({
  heading,
  submitText,
  noteInputId,
  helperText,
  noteRequired = false,
  blocked = false,
  children,
  onClose,
  onSubmit,
}: {
  heading: string;
  submitText: string;
  noteInputId: string;
  helperText?: string;
  /** True when the Worker will not take the request without a note. */
  noteRequired?: boolean;
  /** True while something else in the dialog (such as a size) is still missing. */
  blocked?: boolean;
  /** Shown above the note, for example the size picker. */
  children?: ReactNode;
  onClose: () => void;
  /** Called with the trimmed note, which is empty when the kid wrote none. */
  onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const cannotSubmit = blocked || (noteRequired && note.trim() === '');
  return (
    <Modal
      open
      size="xs"
      modalHeading={heading}
      primaryButtonText={submitText}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={cannotSubmit}
      onRequestClose={onClose}
      onRequestSubmit={() => {
        if (!cannotSubmit) onSubmit(note.trim());
      }}
    >
      <Stack gap={5}>
        {children}
        <TextArea
          id={noteInputId}
          labelText={noteRequired ? 'Add a note (required)' : 'Add a note (optional)'}
          helperText={helperText}
          maxCount={COMMENT_MAX}
          enableCounter
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Stack>
    </Modal>
  );
}
