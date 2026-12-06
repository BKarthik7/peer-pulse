import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HealthResponse } from '@peer-pulse/contracts';
import './style.css';

function App() {
  const [status, setStatus] = useState('Connecting to the API…');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('API health check failed');
        const health = (await response.json()) as HealthResponse;
        setStatus(health.status === 'ok' ? 'API connected' : 'API unavailable');
      })
      .catch((error) => {
        if (!controller.signal.aborted) setStatus('API unavailable. Start the API and refresh.');
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>PeerPulse</h1>
      <p role="status">{status}</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
