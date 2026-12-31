import HomePage from './routes/home/HomePage';

// The site is a single page, so there's no router: react-router-dom and its
// dependencies were ~140 KB of unminified code (more than react-dom itself)
// for one `/` route. Old links ending in `#/` still work - the browser keeps
// the hash, and nothing reads it. Add a router back if a second page appears.
export default function App() {
  return <HomePage />;
}
