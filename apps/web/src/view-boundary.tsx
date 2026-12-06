import { Component, type ReactNode } from 'react';

export class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="welcome">
        <a className="brand" href="/">
          Peer<span>Pulse</span>
        </a>
        <section className="card sign-in">
          <h1>This view could not open.</h1>
          <p>Your saved work remains on the server. Reload the workspace to try again.</p>
          <button onClick={() => location.reload()}>Reload workspace</button>
        </section>
      </main>
    );
  }
}
