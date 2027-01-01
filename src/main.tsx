import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { PlatformBridge } from './platform/PlatformBridge';
import './index.css';

async function bootstrap(): Promise<void> {
  PlatformBridge.setLoadingProgress(0.2);
  await PlatformBridge.init();
  PlatformBridge.setLoadingProgress(0.8);

  const rootElement = document.getElementById('root');
  if (!rootElement) {
    throw new Error('Root element #root not found in index.html');
  }

  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );

  PlatformBridge.setLoadingProgress(1);
  PlatformBridge.gameReady();
}

void bootstrap();
