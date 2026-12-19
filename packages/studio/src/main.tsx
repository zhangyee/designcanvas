import { createRoot } from 'react-dom/client';
import 'grapesjs/dist/css/grapes.min.css';
import './studio.css';
import { App } from './App.js';
import { createStudioClient } from './api/client.js';
const root = document.getElementById('root');
if (!root) throw new Error('Studio root missing');
const taskId = new URLSearchParams(location.search).get('taskId') ?? undefined;
createRoot(root).render(<App client={createStudioClient(fetch, taskId)} />);
