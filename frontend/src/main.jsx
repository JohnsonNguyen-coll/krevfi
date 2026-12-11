import { createRoot } from 'react-dom/client';
import { resolveAppScreen } from './appRoutes.js';
import './styles.css';

const isApp = Boolean(resolveAppScreen(window.location.pathname));
const root = createRoot(document.getElementById('root'));
async function renderPage() {
  if (isApp) {
    const [{ PrivySession }, { Terminal }] = await Promise.all([import('./auth/PrivySession.jsx'), import('./pages/Terminal.jsx')]);
    root.render(<PrivySession><Terminal /></PrivySession>);
  } else {
    const { Landing } = await import('./pages/Landing.jsx');
    root.render(<Landing />);
  }
}
renderPage().catch(() => root.render(<p role="alert">Krevfi couldn’t load. Refresh the page to try again.</p>));
