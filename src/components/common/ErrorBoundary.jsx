import React from 'react';
import { ErrorState } from './States.jsx';
import { reportBoundaryError } from '../../utils/rendererErrorReport.js';
import { reloadPage } from '../../utils/reloadPage.js';

// A React error boundary (1.8.1): a render error in what it wraps shows a plain "this part stopped"
// card with Try again (and Reload window for the whole-window boundary) instead of a blank window, and
// the error goes to the opt-in crash reports (src/utils/rendererErrorReport.js → main). The error's
// message is shown here on this computer only; a report never carries it.
// 24 Dec 2026: the whole window was the only place that had one, so one faulty settings card took the chat and
// its running turn off the screen. Each message, each settings page, the side pane and the IDE now have their own.

// Object fields the string extractor reads (scripts/extract-ui-strings.js), so every language has them.
export const BOUNDARY_TEXT = {
  window: { title: 'Akron Code hit an error', text: 'Part of the window stopped working. Your chats and files are safe.' },
  panel: { title: 'This panel stopped working' },
  message: { title: 'This message cannot be shown' },
  retry: { label: 'Try again' },
  reload: { label: 'Reload window' },
};

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error: error || new Error('render error') };
  }

  componentDidCatch(error, info) {
    try { (this.props.onReport || reportBoundaryError)(error, info); } catch (_) { /* reporting never breaks the fallback */ }
  }

  reset() { this.setState({ error: null }); }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const whole = this.props.scope === 'window';
    let detail = '';
    try { detail = String((error && error.message) || '').slice(0, 300); } catch (_) { detail = ''; }
    return (
      <div className={whole ? 'error-boundary error-boundary-window' : 'error-boundary'} data-testid="error-boundary">
        <ErrorState
          title={whole ? BOUNDARY_TEXT.window.title : (this.props.title || (BOUNDARY_TEXT[this.props.scope] || BOUNDARY_TEXT.panel).title)}
          message={whole ? BOUNDARY_TEXT.window.text : detail}
          onRetry={this.reset}
          retryLabel={BOUNDARY_TEXT.retry.label}
        />
        {whole && (
          <div className="error-boundary-actions">
            {detail && <p className="ui-state-body error-boundary-detail">{detail}</p>}
            <button type="button" className="ui-state-action" onClick={() => { try { reloadPage(); } catch (_) {} }}>{BOUNDARY_TEXT.reload.label}</button>
          </div>
        )}
      </div>
    );
  }
}

export default ErrorBoundary;
