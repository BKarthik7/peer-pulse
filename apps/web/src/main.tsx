import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { ViewBoundary } from './view-boundary';
import './style.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewBoundary>
      <App />
    </ViewBoundary>
  </StrictMode>,
);
