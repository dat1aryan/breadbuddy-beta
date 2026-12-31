import { MotionConfig } from 'framer-motion';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './providers/ToastProvider';
import { CelebrationProvider } from './components/ui/CelebrationSystem';
import './styles/global.css';

const theme = localStorage.getItem('breadbuddy_theme') === 'light' ? 'light' : 'dark';
document.documentElement.classList.add(theme);
document.body.classList.add(theme);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToastProvider>
      <CelebrationProvider>
        <BrowserRouter>
          <MotionConfig reducedMotion="user"><App /></MotionConfig>
        </BrowserRouter>
      </CelebrationProvider>
    </ToastProvider>
  </React.StrictMode>
);

