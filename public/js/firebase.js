// Firebase bağlantısı. SDK public/vendor/firebase altından yüklenir (scripts/vendor-firebase.mjs).
// Yayında yapılandırma Firebase Hosting'in /__/firebase/init.json
// adresinden otomatik gelir; yerelde (localhost) emülatörlere bağlanılır.

import { initializeApp } from '../vendor/firebase/firebase-app.js';
import {
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  connectAuthEmulator,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
} from '../vendor/firebase/firebase-auth.js';
import {
  initializeFirestore,
  connectFirestoreEmulator,
  doc,
  collection,
  query,
  where,
  getDoc,
  getDocs,
  getDocsFromServer,
  getDocFromServer,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
  writeBatch,
  serverTimestamp,
  increment,
  deleteField,
  getCountFromServer,
} from '../vendor/firebase/firebase-firestore.js';

export const emulator = ['localhost', '127.0.0.1'].includes(location.hostname);

async function yapilandirma() {
  if (emulator) {
    return {
      apiKey: 'demo-anahtar',
      authDomain: 'demo-cenga.firebaseapp.com',
      projectId: 'demo-cenga',
      appId: '1:000000000000:web:0000000000000000',
    };
  }
  const yanit = await fetch('/__/firebase/init.json', { cache: 'no-store' });
  if (!yanit.ok) throw new Error('yapilandirma-yok');
  return yanit.json();
}

export let app;
export let auth;
export let db;

export async function firebaseBaslat() {
  app = initializeApp(await yapilandirma());
  auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence],
  });
  db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  if (emulator) {
    connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(db, location.hostname, 8080);
  }
}

export {
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  doc,
  collection,
  query,
  where,
  getDoc,
  getDocs,
  getDocsFromServer,
  getDocFromServer,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
  writeBatch,
  serverTimestamp,
  increment,
  deleteField,
  getCountFromServer,
};
