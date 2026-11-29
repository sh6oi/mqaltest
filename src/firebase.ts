import { initializeApp } from 'firebase/app';
import { getAnalytics, isSupported as isAnalyticsSupported } from 'firebase/analytics';
import { getAuth } from 'firebase/auth';

export const INSTAGRAM_CONTACT_URL =
  'https://www.instagram.com/mojtabakr1.sc?jplx=ZjBkdGpraHR0M3cx';

export const INSTAGRAM_HANDLE = '@mojtabakr1.sc';

export const firebaseConfig = {
  apiKey: 'AIzaSyCgk6tQY9o8wG_mti70c8vA2M2ODSIlEfE',
  authDomain: 'mqalll.firebaseapp.com',
  projectId: 'mqalll',
  storageBucket: 'mqalll.firebasestorage.app',
  messagingSenderId: '690499269735',
  appId: '1:690499269735:web:cda8f696e28f1757db90c2',
  measurementId: 'G-HBMKM98R3B',
};

export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);

// Initialize Analytics lazily only when supported (never blocks login or throws in iframes)
void isAnalyticsSupported()
  .then((supported) => {
    if (supported) {
      getAnalytics(firebaseApp);
    }
  })
  .catch(() => {
    // Ignore analytics errors
  });
