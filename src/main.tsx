import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {installJarvisAuthFetch} from './services/jarvisAuthFetch';

try {
  installJarvisAuthFetch();
} catch {
  // Never block React mounting in restricted preview sandboxes
}

createRoot(document.getElementById('root')!).render(<App />);
