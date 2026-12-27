"use client";

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  ENCRYPTED_CHAT_VAULT_KEY,
  LEGACY_CHAT_STORAGE_KEY,
  decryptChatVault,
  encryptChatVault,
  generateChatSessionId,
  isValidChatSessionId,
  type EncryptedChatVault,
} from "@/lib/chat-crypto";

export type Message = {
  id: string;
  role: "user" | "bot";
  content: string;
  sensitive?: boolean;
  imageUrl?: string;
  imageName?: string;
  fileSize?: string;
};

export type ChatThread = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  encrypted?: boolean;
};

interface ChatHistoryContextType {
  threads: ChatThread[];
  activeThreadId: string | null;
  createNewThread: (title?: string, explicitId?: string) => string;
  switchThread: (id: string | null) => void;
  deleteThread: (id: string) => void;
  addMessageToThread: (threadId: string, message: Message) => void;
  updateMessageInThread: (threadId: string, messageId: string, content: string) => void;
  updateThreadTitle: (threadId: string, title: string) => void;
  getActiveThread: () => ChatThread | undefined;
  isLoaded: boolean;
}

const ChatHistoryContext = createContext<ChatHistoryContextType | undefined>(undefined);

function sanitizeChatThreads(raw: unknown): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  const clean: ChatThread[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const t = item as Record<string, unknown>;
    const rawId = typeof t.id === "string" ? t.id.trim() : "";
    const id = rawId && isValidChatSessionId(rawId) ? rawId : generateChatSessionId();
    const title = typeof t.title === "string" && t.title.trim() ? t.title : "New Chat";
    const createdAt = typeof t.createdAt === "number" && Number.isFinite(t.createdAt) ? t.createdAt : Date.now();
    const updatedAt = typeof t.updatedAt === "number" && Number.isFinite(t.updatedAt) ? t.updatedAt : createdAt;
    const rawMessages = Array.isArray(t.messages) ? t.messages : [];
    const messages: Message[] = rawMessages
      .filter((m): m is Record<string, unknown> => !!m && typeof m === "object" && typeof (m as Record<string, unknown>).content === "string")
      .map((m, idx) => ({
        id: typeof m.id === "string" && m.id ? m.id : `msg_${createdAt}_${idx}`,
        role: m.role === "user" ? "user" : "bot",
        content: String(m.content || ""),
        ...(typeof m.sensitive === "boolean" ? { sensitive: m.sensitive } : {}),
        ...(typeof m.imageUrl === "string" ? { imageUrl: m.imageUrl } : {}),
        ...(typeof m.imageName === "string" ? { imageName: m.imageName } : {}),
        ...(typeof m.fileSize === "string" ? { fileSize: m.fileSize } : {}),
      }));
    clean.push({ id, title, messages, createdAt, updatedAt, encrypted: true });
  }
  return clean;
}

export function ChatHistoryProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const vaultScope = (user?.id || user?.email || "guest").trim().toLowerCase();

  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const saveSeqRef = useRef(0);

  // Load and decrypt chat sessions from AES-256-GCM vault (migrating any legacy plaintext history)
  useEffect(() => {
    let active = true;
    setIsLoaded(false);

    async function loadVault() {
      let recovered: ChatThread[] = [];
      try {
        const encryptedRaw = localStorage.getItem(ENCRYPTED_CHAT_VAULT_KEY);
        if (encryptedRaw) {
          const parsedVault = JSON.parse(encryptedRaw) as EncryptedChatVault;
          const decrypted = await decryptChatVault<ChatThread>(parsedVault, vaultScope);
          recovered = sanitizeChatThreads(decrypted);
        } else {
          const legacyRaw = localStorage.getItem(LEGACY_CHAT_STORAGE_KEY);
          if (legacyRaw) {
            const parsedLegacy = JSON.parse(legacyRaw);
            recovered = sanitizeChatThreads(parsedLegacy);
          }
        }
      } catch (e) {
        console.error("Failed to decrypt chat vault, resetting cache:", e);
        recovered = [];
      }

      if (!active) return;
      setThreads(recovered);
      setIsLoaded(true);
    }

    void loadVault();
    return () => {
      active = false;
    };
  }, [vaultScope]);

  // Persist sanitized threads encrypted with AES-256-GCM; never retain plaintext chat history
  useEffect(() => {
    if (!isLoaded) return;
    const seq = ++saveSeqRef.current;
    const localSafeThreads: ChatThread[] = threads.map((thread) => ({
      ...thread,
      encrypted: true,
      messages: thread.messages.map((message) =>
        message.sensitive
          ? {
              ...message,
              content:
                "Prescription scan details are not retained in local chat history. If the scan was saved, review it in Reports.",
            }
          : message
      ),
    }));

    void (async () => {
      try {
        const vault = await encryptChatVault(localSafeThreads, vaultScope);
        if (seq !== saveSeqRef.current) return;
        if (vault) {
          localStorage.setItem(ENCRYPTED_CHAT_VAULT_KEY, JSON.stringify(vault));
          localStorage.removeItem(LEGACY_CHAT_STORAGE_KEY);
        }
      } catch (e) {
        console.error("Failed to encrypt chat sessions:", e);
      }
    })();
  }, [threads, isLoaded, vaultScope]);

  const createNewThread = useCallback((title: string = "New Chat", explicitId?: string) => {
    const id =
      explicitId && isValidChatSessionId(explicitId) ? explicitId : generateChatSessionId();
    const now = Date.now();
    const newThread: ChatThread = {
      id,
      title,
      messages: [],
      createdAt: now,
      updatedAt: now,
      encrypted: true,
    };
    setThreads((prev) => {
      if (prev.some((t) => t.id === id)) return prev;
      return [newThread, ...prev];
    });
    setActiveThreadId(id);
    return id;
  }, []);

  const switchThread = useCallback((id: string | null) => {
    setActiveThreadId(id);
  }, []);

  const deleteThread = useCallback((id: string) => {
    setThreads((prev) => prev.filter((t) => t.id !== id));
    setActiveThreadId((curr) => (curr === id ? null : curr));
  }, []);

  const addMessageToThread = (threadId: string, message: Message) => {
    setThreads((prev) =>
      prev.map((t) => {
        if (t.id === threadId) {
          // Auto-generate title from first user message if it's currently "New Chat"
          let newTitle = t.title;
          const safeContent = typeof message?.content === "string" ? message.content : "";
          const safeMessages = Array.isArray(t.messages) ? t.messages : [];
          if (safeMessages.length === 0 && message.role === "user") {
            const words = message.sensitive ? ["Prescription", "scan"] : safeContent.split(" ");
            newTitle = words.slice(0, 4).join(" ") + (words.length > 4 ? "..." : "");
          }
          return {
            ...t,
            title: newTitle,
            messages: [...safeMessages, { ...message, content: safeContent }],
            updatedAt: Date.now(),
          };
        }
        return t;
      }).sort((a, b) => b.updatedAt - a.updatedAt)
    );
  };

  const updateMessageInThread = (threadId: string, messageId: string, content: string) => {
    setThreads(prev => 
      prev.map(t => {
        if (t.id === threadId) {
          return {
            ...t,
            updatedAt: Date.now(),
            messages: t.messages.map(m => 
              m.id === messageId ? { ...m, content } : m
            )
          };
        }
        return t;
      })
    );
  };

  const updateThreadTitle = (threadId: string, title: string) => {
    setThreads(prev =>
      prev.map(t =>
        t.id === threadId
          ? { ...t, title, updatedAt: Date.now() }
          : t
      )
    );
  };

  const getActiveThread = () => {
    return threads.find((t) => t.id === activeThreadId);
  };

  return (
    <ChatHistoryContext.Provider
      value={{
        threads,
        activeThreadId,
        createNewThread,
        switchThread,
        deleteThread,
        addMessageToThread,
        updateMessageInThread,
        updateThreadTitle,
        getActiveThread,
        isLoaded,
      }}
    >
      {children}
    </ChatHistoryContext.Provider>
  );
}

export function useChatHistory() {
  const context = useContext(ChatHistoryContext);
  if (context === undefined) {
    throw new Error("useChatHistory must be used within a ChatHistoryProvider");
  }
  return context;
}
