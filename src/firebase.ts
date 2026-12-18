import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  onAuthStateChanged,
  setPersistence,
  signInAnonymously,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export function isRestrictedInAppWebView(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Zalo|ZaloTheme|FBAN|FBAV|FB_IAB|Messenger|Instagram|Line\/|MicroMessenger|BytedanceWebview|TikTok|;\s*wv\)/i.test(
    ua
  );
}

export function formatWebViewHint(message: string): string {
  if (!isRestrictedInAppWebView()) return message;
  if (/Zalo|trình duyệt/i.test(message)) return message;
  return `${message} (Nếu đang mở trong Zalo, hãy bấm dấu ⋯ → Mở bằng trình duyệt Chrome/Safari).`;
}

const app = initializeApp(firebaseConfig);

function initDb(): Firestore {
  try {
    return initializeFirestore(
      app,
      isRestrictedInAppWebView()
        ? { experimentalForceLongPolling: true }
        : { experimentalAutoDetectLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

function initAuth(): Auth {
  try {
    return initializeAuth(app, {
      persistence: isRestrictedInAppWebView()
        ? [inMemoryPersistence]
        : [
            browserLocalPersistence,
            browserSessionPersistence,
            inMemoryPersistence,
          ],
    });
  } catch {
    return getAuth(app);
  }
}

export const db = initDb();
export const auth = initAuth();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function waitForInitialAuth(): Promise<User | null> {
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  return new Promise((resolve) => {
    let done = false;
    const timer = window.setTimeout(() => {
      if (!done) {
        done = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, 600);
    const unsub = onAuthStateChanged(auth, (user) => {
      if (!done) {
        done = true;
        window.clearTimeout(timer);
        unsub();
        resolve(user);
      }
    });
  });
}

function withAuthTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function ensureFirebaseSignedIn(): Promise<User> {
  const existingUser = await waitForInitialAuth();
  if (existingUser) {
    return existingUser;
  }

  const timeoutMsg = formatWebViewHint(
    'Quá thời gian khởi tạo phiên kết nối phòng trực tuyến.'
  );

  try {
    const result = await withAuthTimeout(
      signInAnonymously(auth),
      6500,
      timeoutMsg
    );
    if (!result.user) {
      throw new Error(formatWebViewHint('Không thể khởi tạo phiên kết nối phòng.'));
    }
    return result.user;
  } catch (firstErr) {
    const firstCode =
      typeof firstErr === 'object' && firstErr !== null && 'code' in firstErr
        ? String((firstErr as { code?: unknown }).code)
        : '';
    if (
      firstCode === 'auth/operation-not-allowed' ||
      firstCode === 'auth/admin-restricted-operation'
    ) {
      throw new Error(
        'Chưa bật đăng nhập ẩn danh (Anonymous) trong Firebase Console. Hãy bật Anonymous tại Authentication → Sign-in method rồi thử lại.'
      );
    }

    // Retry once using pure in-memory persistence when WebView blocks localStorage/cookies
    try {
      await withAuthTimeout(
        setPersistence(auth, inMemoryPersistence),
        2000,
        timeoutMsg
      );
      const retryResult = await withAuthTimeout(
        signInAnonymously(auth),
        5000,
        timeoutMsg
      );
      if (retryResult.user) {
        return retryResult.user;
      }
    } catch {
      // Fall through to formatted error below
    }

    throw new Error(
      formatWebViewHint('Không thể khởi tạo phiên kết nối phòng trực tuyến.')
    );
  }
}
