import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { triggerSingleChunkReload } from './utils/lazyWithRetry.ts';

window.addEventListener('vite:preloadError', (event) => {
  if (triggerSingleChunkReload()) {
    event.preventDefault();
  }
});

createRoot(document.getElementById('root')!).render(<App />);
