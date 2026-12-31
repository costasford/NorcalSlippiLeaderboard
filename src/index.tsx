import { createRoot } from 'react-dom/client';
import App from './components/App';
import './index.css';

// React 18's entry point. The old ReactDOM.render() still works but runs the
// app in React 17 compatibility mode (and logs a warning on every load).
createRoot(document.getElementById('app')!).render(<App />);
