// Browser/Android Back-button sub-view history integration for App.tsx. Permanent.
//
// Keeps one in-app history entry pushed whenever the user is inside a sub-view, overlay, or kid
// preview so Android's system Back button or browser Back steps back instead of exiting the app.
import { useEffect, useRef } from 'react';

export function useSubViewBackHandler(inSubView: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  const pushedHistoryRef = useRef(false);
  useEffect(() => {
    if (inSubView && !pushedHistoryRef.current) {
      window.history.pushState({ familyChoresSubView: true }, '');
      pushedHistoryRef.current = true;
    } else if (!inSubView) {
      pushedHistoryRef.current = false;
    }
  }, [inSubView]);

  useEffect(() => {
    const onPopState = () => {
      pushedHistoryRef.current = false;
      onBackRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
}
