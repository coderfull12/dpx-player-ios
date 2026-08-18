import React from 'react';
import { logEvent } from '../utils/diagLog';
import DiagLogViewer from './DiagLogViewer';

/**
 * Catches render-time JS errors anywhere below it and shows a readable,
 * screenshot-able report (via DiagLogViewer) instead of React Native's
 * default red screen (dev) or a blank/frozen screen (production, where the
 * red screen is disabled). Paired with the global handler in App.js, which
 * catches errors OUTSIDE React's render (async callbacks, event handlers) —
 * neither one alone covers both cases.
 *
 * "Restart" just clears the caught error and re-renders children; for most
 * bugs that's enough to get back to a working app without a full app kill.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    logEvent('crash', error?.message || String(error), { stack: (info?.componentStack || '').slice(0, 800) });
  }

  render() {
    if (this.state.error) {
      return (
        <DiagLogViewer
          visible
          fatalError={this.state.error}
          onClose={() => this.setState({ error: null })}
        />
      );
    }
    return this.props.children;
  }
}
