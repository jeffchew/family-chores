// Browser entry point. Permanent. index.html loads this file, and it mounts the React app into
// the #root element.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
// Global styles. Importing here lets Vite bundle the Carbon CSS and fonts.
import './styles.scss';

const root = document.getElementById('root');
// Fail loudly if index.html is missing #root, instead of rendering nothing.
if (!root) throw new Error('Missing #root element');

// StrictMode runs extra development-only checks, such as double-invoking effects, to catch bugs early.
createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
