import { createTheme, MantineProvider } from '@mantine/core';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@mantine/core/styles.css';
import '@fontsource-variable/inter';
import { App } from './App';
import './styles.css';

const theme = createTheme({
  fontFamily: 'Inter Variable, Inter, system-ui, sans-serif',
  primaryColor: 'violet',
  primaryShade: 7,
  defaultRadius: 'md',
  autoContrast: true,
  respectReducedMotion: true,
  colors: {
    violet: [
      '#f5f2ff',
      '#eae4ff',
      '#d5c9ff',
      '#bca8fc',
      '#a189f5',
      '#8868ed',
      '#7555da',
      '#6341c5',
      '#5134a3',
      '#422b84',
    ],
    gray: [
      '#f8f9fb',
      '#eff1f5',
      '#e2e5ec',
      '#cfd4df',
      '#adb4c4',
      '#7c8599',
      '#58647b',
      '#4e586e',
      '#333d51',
      '#1d2638',
    ],
  },
  headings: {
    fontWeight: '650',
    sizes: {
      h1: { fontSize: '1.85rem', lineHeight: '1.25' },
      h2: { fontSize: '1.4rem' },
      h3: { fontSize: '1.15rem' },
      h4: { fontSize: '0.95rem' },
    },
  },
});

class RenderBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <main className="loading-screen">
          <h1>The workspace couldn’t be displayed</h1>
          <p>Your saved applications are still on this device.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
        </main>
      );
    return this.props.children;
  }
}
const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <React.StrictMode>
      <RenderBoundary>
        <MantineProvider theme={theme} forceColorScheme="light">
          <App />
        </MantineProvider>
      </RenderBoundary>
    </React.StrictMode>,
  );
