import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import './style.css';
import './guest.css';

const root=document.getElementById('root');
if(!root) throw new Error('Missing booking app root.');
createRoot(root).render(<App/>);
