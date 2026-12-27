/**
 * SecureStore-backed authentication session manager with web/memory fallback.
 * Stores accessToken, refreshToken, expiry timestamp, and user profile.
 * Safe to import in Node unit tests (no top-level native crash).
 */
import type { UserProfile } from "./contracts";

export const AUTH_SESSION_STORAGE_KEY = "stampies_auth_session_v1";

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  user: UserProfile | null;
}

export interface TokenStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

export function createMemoryTokenStorage(): TokenStorage {
  const map = new Map<string, string>();
  return {
    async getItem(key: string): Promise<string | null> {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    async setItem(key: string, value: string): Promise<void> {
      map.set(key, value);
    },
    async deleteItem(key: string): Promise<void> {
      map.delete(key);
    },
  };
}

interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getWebLocalStorage(): WebStorageLike | null {
  try {
    const ls = (globalThis as { localStorage?: WebStorageLike }).localStorage;
    if (
      ls &&
      typeof ls.getItem === "function" &&
      typeof ls.setItem === "function" &&
      typeof ls.removeItem === "function"
    ) {
      return ls;
    }
  } catch {
    return null;
  }
  return null;
}

export function createDefaultTokenStorage(): TokenStorage {
  const fallback = createMemoryTokenStorage();
  let secureStoreLoaded = false;
  let secureStore: {
    getItemAsync: (key: string) => Promise<string | null>;
    setItemAsync: (key: string, value: string) => Promise<void>;
    deleteItemAsync: (key: string) => Promise<void>;
    isAvailableAsync?: () => Promise<boolean>;
  } | null = null;
  let asyncStorageLoaded = false;
  let asyncStorage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  } | null = null;

  function isNodeRuntime(): boolean {
    return (
      typeof process !== "undefined" &&
      Boolean((process as { versions?: { node?: string } }).versions?.node)
    );
  }

  async function resolveNativeSecureStore() {
    if (secureStoreLoaded) {
      return secureStore;
    }
    secureStoreLoaded = true;
    try {
      // Avoid loading native Expo modules in Node unit tests
      if (isNodeRuntime()) {
        return null;
      }
      const mod = await import("expo-secure-store");
      if (mod && typeof mod.getItemAsync === "function") {
        if (typeof mod.isAvailableAsync === "function") {
          const available = await mod.isAvailableAsync();
          if (!available) {
            return null;
          }
        }
        secureStore = mod;
      }
    } catch {
      secureStore = null;
    }
    return secureStore;
  }

  async function resolveAsyncStorage() {
    if (asyncStorageLoaded) {
      return asyncStorage;
    }
    asyncStorageLoaded = true;
    try {
      if (isNodeRuntime()) {
        return null;
      }
      const mod = await import("@react-native-async-storage/async-storage");
      const candidate = (mod as unknown as { default?: typeof asyncStorage }).default;
      if (candidate && typeof candidate.getItem === "function") {
        asyncStorage = candidate;
      }
    } catch {
      asyncStorage = null;
    }
    return asyncStorage;
  }

  return {
    async getItem(key: string): Promise<string | null> {
      try {
        const native = await resolveNativeSecureStore();
        if (native) {
          return await native.getItemAsync(key);
        }
        const rnAsync = await resolveAsyncStorage();
        if (rnAsync) {
          return await rnAsync.getItem(key);
        }
        const web = getWebLocalStorage();
        if (web) {
          return web.getItem(key);
        }
      } catch {
        // Fall through to memory fallback
      }
      return fallback.getItem(key);
    },
    async setItem(key: string, value: string): Promise<void> {
      try {
        const native = await resolveNativeSecureStore();
        if (native) {
          await native.setItemAsync(key, value);
          return;
        }
        const rnAsync = await resolveAsyncStorage();
        if (rnAsync) {
          await rnAsync.setItem(key, value);
          return;
        }
        const web = getWebLocalStorage();
        if (web) {
          web.setItem(key, value);
          return;
        }
      } catch {
        // Fall through to memory fallback
      }
      await fallback.setItem(key, value);
    },
    async deleteItem(key: string): Promise<void> {
      try {
        const native = await resolveNativeSecureStore();
        if (native) {
          await native.deleteItemAsync(key);
          return;
        }
        const rnAsync = await resolveAsyncStorage();
        if (rnAsync) {
          await rnAsync.removeItem(key);
          return;
        }
        const web = getWebLocalStorage();
        if (web) {
          web.removeItem(key);
          return;
        }
      } catch {
        // Fall through to memory fallback
      }
      await fallback.deleteItem(key);
    },
  };
}

function isValidSession(raw: unknown): raw is AuthSession {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const s = raw as Record<string, unknown>;
  return (
    typeof s.accessToken === "string" &&
    s.accessToken.length > 0 &&
    typeof s.refreshToken === "string" &&
    s.refreshToken.length > 0 &&
    typeof s.expiresAtMs === "number" &&
    Number.isFinite(s.expiresAtMs)
  );
}

export type SessionListener = (session: AuthSession | null) => void;

export class AuthSessionManager {
  private session: AuthSession | null = null;
  private listeners = new Set<SessionListener>();
  private readonly storage: TokenStorage;

  constructor(storage: TokenStorage = createDefaultTokenStorage()) {
    this.storage = storage;
  }

  async hydrate(): Promise<AuthSession | null> {
    try {
      const raw = await this.storage.getItem(AUTH_SESSION_STORAGE_KEY);
      if (!raw) {
        this.session = null;
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      if (!isValidSession(parsed)) {
        await this.storage.deleteItem(AUTH_SESSION_STORAGE_KEY);
        this.session = null;
        return null;
      }
      this.session = parsed;
      this.emit();
      return parsed;
    } catch {
      this.session = null;
      return null;
    }
  }

  getSession(): AuthSession | null {
    return this.session ? { ...this.session } : null;
  }

  getAccessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  getRefreshToken(): string | null {
    return this.session?.refreshToken ?? null;
  }

  isAccessTokenExpired(skewMs = 30_000, nowMs = Date.now()): boolean {
    if (!this.session) {
      return true;
    }
    return nowMs + skewMs >= this.session.expiresAtMs;
  }

  async setSession(session: AuthSession): Promise<void> {
    this.session = { ...session };
    await this.storage.setItem(
      AUTH_SESSION_STORAGE_KEY,
      JSON.stringify(this.session),
    );
    this.emit();
  }

  async setFromAuthPayload(payload: {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    user?: UserProfile | null;
  }): Promise<AuthSession> {
    const next: AuthSession = {
      accessToken: payload.accessToken,
      refreshToken: payload.refreshToken,
      expiresAtMs: Date.now() + Math.max(60, payload.expiresIn) * 1000,
      user: payload.user !== undefined ? payload.user : (this.session?.user ?? null),
    };
    await this.setSession(next);
    return next;
  }

  async updateTokens(tokens: {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  }): Promise<AuthSession> {
    return this.setFromAuthPayload({
      ...tokens,
      user: this.session?.user ?? null,
    });
  }

  async clearSession(): Promise<void> {
    this.session = null;
    await this.storage.deleteItem(AUTH_SESSION_STORAGE_KEY);
    this.emit();
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getSession();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export const authSession = new AuthSessionManager();
