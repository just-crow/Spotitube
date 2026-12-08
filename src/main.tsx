import { createRoot } from 'react-dom/client';
import '../style.css';
import './wrapped.css';
import App from './App';

createRoot(document.getElementById('root')!).render(<App />);
