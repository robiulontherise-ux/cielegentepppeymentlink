import React from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import EmailLogin from './pages/EmailLogin.jsx';
import Dashboard from './pages/Dashboard.jsx';
import LegalPages from './pages/LegalPages.jsx';
import ReportPage from './pages/ReportPage.jsx';
import { LanguageProvider } from './context/LanguageContext.jsx';
import './tailwind.css';
import './styles.css';

const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/login" replace /> },
  { path: '/login', element: <EmailLogin /> },
  { path: '/dashboard', element: <Dashboard /> },
  { path: '/privacy', element: <LegalPages page="privacy" /> },
  { path: '/terms', element: <LegalPages page="terms" /> },
  { path: '/data-deletion', element: <LegalPages page="data-deletion" /> },
  { path: '/report', element: <ReportPage /> },
  { path: '*', element: <Navigate to="/login" replace /> },
]);

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <LanguageProvider>
      <RouterProvider router={router} />
    </LanguageProvider>
  </React.StrictMode>,
);
