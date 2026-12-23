import { Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidCatch(error: Error) { console.error('[UzbekRace] UI error', error); }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="loading">
        <div className="brand-mark">UzbekRace</div>
        <p>Something went wrong in the interface.</p>
        <p className="muted small">{this.state.error.message}</p>
        <button className="btn primary" onClick={() => location.reload()}>Reload (your seat is kept)</button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(<Boundary><App /></Boundary>);


