import { Component, type ErrorInfo, type ReactNode } from 'react'

// If a page crashes, show what went wrong instead of a blank screen, so it
// can be reported and the rest of the app still works.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <main className="page">
        <h1>Something went wrong</h1>
        <p>This page hit an error. Send this message to get it fixed:</p>
        <pre className="error" style={{ whiteSpace: 'pre-wrap' }}>
          {this.state.error.message}
        </pre>
        <div className="row-buttons">
          <button onClick={() => (window.location.hash = '#/', window.location.reload())}>Go to Bills</button>
          <button className="secondary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    )
  }
}
