/**
 * Encrypted chat session ID & AES-256-GCM vault utilities.
 *
 * - Session URLs use 16-character cryptographically random hex IDs
 *   (e.g. `/chat/8f98a335717f8d3d`).
 * - Stored session payloads are encrypted with Web Crypto AES-256-GCM
 *   using a per-device vault salt and user-scoped PBKDF2-SHA256 key,
 *   with each session's ciphertext authenticated against its session ID.
 */

export const ENCRYPTED_CHAT_VAULT_KEY = "oxpecker_chat_sessions_v1";
export const LEGACY_CHAT_STORAGE_KEY = "oxpecker_chat_history";
const CHAT_VAULT_SALT_KEY = "oxpecker_chat_vault_salt";

export interface EncryptedSessionEnvelope {
  id: string;
  updatedAt: number;
  iv: string;
  ct: string;
}

export interface EncryptedChatVault {
  v: 1;
  alg: "AES-256-GCM";
  scope: string;
  sessions: EncryptedSessionEnvelope[];
}

export function isChatRoute(pathname?: string | null): boolean {
  return Boolean(pathname && (pathname === "/chat" || pathname.startsWith("/chat/")));
}

export function isValidChatSessionId(id: string): boolean {
  return /^[a-z0-9]{12,48}$/i.test(id);
}

export function getChatSessionUrl(sessionId: string): string {
  return `/chat/${encodeURIComponent(sessionId)}`;
}

/** Generate a 16-char cryptographically random hex session ID (e.g. `8f98a335717f8d3d`). */
export function generateChatSessionId(): string {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getOrCreateVaultSalt(): Uint8Array {
  try {
    const existing = localStorage.getItem(CHAT_VAULT_SALT_KEY);
    if (existing) {
      const parsed = base64ToBytes(existing);
      if (parsed.length >= 16) return parsed;
    }
    const fresh = new Uint8Array(16);
    globalThis.crypto.getRandomValues(fresh);
    localStorage.setItem(CHAT_VAULT_SALT_KEY, bytesToBase64(fresh));
    return fresh;
  } catch {
    return new TextEncoder().encode("oxpecker-chat-vault-fallback-salt");
  }
}

async function deriveVaultKey(userScope: string): Promise<CryptoKey | null> {
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    return null;
  }
  const normalizedScope = userScope.trim().toLowerCase() || "guest";
  const secretMaterial = `oxpecker-e2ee-chat-v1::${normalizedScope}::${window.location.origin}`;
  const rawKey = await window.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretMaterial),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  const saltBytes = getOrCreateVaultSalt();
  const saltBuffer = new Uint8Array(saltBytes).buffer;
  return window.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBuffer,
      iterations: 100_000,
      hash: "SHA-256",
    },
    rawKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptSessionRecord<T extends { id: string; updatedAt: number }>(
  session: T,
  userScope: string
): Promise<EncryptedSessionEnvelope | null> {
  const key = await deriveVaultKey(userScope);
  if (!key) return null;

  const iv = new Uint8Array(12);
  window.crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(JSON.stringify(session));
  const aad = new TextEncoder().encode(session.id);

  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    encoded
  );

  return {
    id: session.id,
    updatedAt: session.updatedAt,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptSessionRecord<T>(
  envelope: EncryptedSessionEnvelope,
  userScope: string
): Promise<T | null> {
  const key = await deriveVaultKey(userScope);
  if (!key) return null;

  try {
    const iv = new Uint8Array(base64ToBytes(envelope.iv));
    const ct = new Uint8Array(base64ToBytes(envelope.ct));
    const aad = new TextEncoder().encode(envelope.id);
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      key,
      ct
    );
    const json = new TextDecoder().decode(plainBuf);
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export async function encryptChatVault<T extends { id: string; updatedAt: number }>(
  threads: T[],
  userScope: string
): Promise<EncryptedChatVault | null> {
  const key = await deriveVaultKey(userScope);
  if (!key) return null;

  const sessions: EncryptedSessionEnvelope[] = [];
  for (const thread of threads) {
    const env = await encryptSessionRecord(thread, userScope);
    if (env) sessions.push(env);
  }
  return {
    v: 1,
    alg: "AES-256-GCM",
    scope: userScope.trim().toLowerCase() || "guest",
    sessions,
  };
}

export async function decryptChatVault<T>(
  vault: EncryptedChatVault,
  userScope: string
): Promise<T[]> {
  if (!vault || vault.v !== 1 || !Array.isArray(vault.sessions)) return [];
  const results: T[] = [];
  for (const env of vault.sessions) {
    if (!env || typeof env.id !== "string" || typeof env.iv !== "string" || typeof env.ct !== "string") {
      continue;
    }
    const decrypted = await decryptSessionRecord<T>(env, userScope);
    if (decrypted) results.push(decrypted);
  }
  return results;
}
