import { createRoot } from 'react-dom/client';
import { applyTheme, loadTheme } from '@clipply/ui';

import './app.css';
import { App } from './App';
import { log } from './services/log';

window.addEventListener('error', (e) => log.error('uncaught error', { error: e.error ?? e.message }));
window.addEventListener('unhandledrejection', (e) => log.error('unhandled rejection', { error: e.reason }));

applyTheme(loadTheme());
createRoot(document.getElementById('root')!).render(<App />);
