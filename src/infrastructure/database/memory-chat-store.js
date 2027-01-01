// Saved chat history behind a repository interface (D1 adapter later).
import { AuthorizationError } from "../../domain/errors.js";

export function createMemoryChatStore() {
  /** @type {Map<string, { id: string, userId: string, title: string, messages: any[], updatedAt: number }>} */
  const chats = new Map();
  return {
    /** @param {{ id?: string, userId: string, title: string, messages: any[] }} input */
    async save(input) {
      if (typeof input.title !== "string" || !Array.isArray(input.messages) || input.messages.length > 40) throw new AuthorizationError("Invalid chat");
      let id = input.id && chats.has(input.id) ? input.id : crypto.randomUUID();
      const existing = chats.get(id);
      if (existing && existing.userId !== input.userId) throw new AuthorizationError("Chat belongs to another user");
      const record = { id, userId: input.userId, title: input.title.slice(0, 80), messages: input.messages, updatedAt: Date.now() };
      chats.set(id, record);
      return record;
    },
    /** @param {string} userId @param {string} id */
    async get(userId, id) {
      const c = chats.get(id);
      if (!c) return null;
      if (c.userId !== userId) throw new AuthorizationError("Chat belongs to another user");
      return c;
    },
    /** @param {string} userId */
    async list(userId) { return [...chats.values()].filter((c) => c.userId === userId).sort((a, b) => b.updatedAt - a.updatedAt); },
    /** @param {string} userId @param {string} id */
    async remove(userId, id) { await this.get(userId, id); return chats.delete(id); },
  };
}
