import React from 'react';
import { createRoot } from 'react-dom/client';
import '../app/globals.css';
import WeatherApp from '../app/app/page';
import ImprintPage from '../app/impressum/content';
import PrivacyPage from '../app/privacy/content';

const path = window.location.pathname.replace(/\/$/, '');
const Page = path === '/impressum'
  ? ImprintPage
  : path === '/privacy'
    ? PrivacyPage
    : WeatherApp;

createRoot(document.getElementById('root')!).render(<React.StrictMode><Page /></React.StrictMode>);
