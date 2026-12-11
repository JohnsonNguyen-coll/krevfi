import { createRoot } from 'react-dom/client';
import { PrivySession } from './auth/PrivySession.jsx';
import { Landing } from './pages/Landing.jsx';
import { Terminal } from './pages/Terminal.jsx';
import { resolveAppScreen } from './appRoutes.js';
import './styles.css';

const isApp = Boolean(resolveAppScreen(window.location.pathname));
createRoot(document.getElementById('root')).render(isApp
  ? <PrivySession><Terminal /></PrivySession>
  : <Landing />);
