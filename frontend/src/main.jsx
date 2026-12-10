import { createRoot } from 'react-dom/client';
import { PrivySession } from './auth/PrivySession.jsx';
import { Landing } from './pages/Landing.jsx';
import { Terminal } from './pages/Terminal.jsx';
import './styles.css';

const isApp = /^\/app\/?$/.test(window.location.pathname);
createRoot(document.getElementById('root')).render(isApp
  ? <PrivySession><Terminal /></PrivySession>
  : <Landing />);
