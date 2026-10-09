import { createRoot } from 'react-dom/client';
import 'grapesjs/dist/css/grapes.min.css';
import './studio.css';
import { App } from './App.js';
const root = document.getElementById('root');
if (!root) throw new Error('Studio root missing');
createRoot(root).render(<App />);
