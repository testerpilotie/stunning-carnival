import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { saveBackup } from '../db/backup';
import { go } from '../lib/router';

interface State {
  error: Error | null;
}

/**
 * Catches a crash in one screen so the app never goes blank: the tab bar stays usable
 * and a backup can still be saved. Keyed by route in App, so moving to another screen resets it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Screen crashed', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <CrashCard message={this.state.error.message} />;
  }
}

function CrashCard({ message }: { message: string }) {
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const onHome = window.location.hash.replace(/^#\/?/, '') === '';
  return (
    <div className="card" role="alert" style={{ marginTop: 24 }}>
      <h2>This screen hit an error</h2>
      <p style={{ margin: '0 0 12px', color: 'var(--ink-2)', fontSize: 15 }}>
        Your sessions are still stored on this phone. Save a backup to be safe, then carry on from another screen.
      </p>
      <button
        className="btn primary block"
        disabled={saved === 'saving'}
        onClick={async () => {
          setSaved('saving');
          try {
            setSaved((await saveBackup()) ? 'saved' : 'idle');
          } catch {
            setSaved('failed');
          }
        }}
      >
        {saved === 'saved' ? 'Backup saved' : saved === 'saving' ? 'Saving…' : 'Save backup'}
      </button>
      {saved === 'failed' && <p className="hint neg">The backup could not be saved from here. Try Settings → Save backup.</p>}
      {/* If Home itself crashed, going "home" would land on the same error; Settings has backup and restore. */}
      {onHome ? (
        <button className="btn block" style={{ marginTop: 10 }} onClick={() => go('/settings', true)}>
          Open Settings
        </button>
      ) : (
        <button className="btn block" style={{ marginTop: 10 }} onClick={() => go('/', true)}>
          Go to home
        </button>
      )}
      <p className="hint" style={{ marginBottom: 0, wordBreak: 'break-word' }}>Error: {message}</p>
    </div>
  );
}
