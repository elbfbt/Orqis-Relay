// In-memory repositories behind an interface. A D1 adapter can replace them
// without touching the orchestrator; ownership is enforced server-side here.
/** @typedef {import('../../domain/types').Run} Run */
import { AuthorizationError } from "../../domain/errors.js";

export function createMemoryRunStore() {
  /** @type {Map<string, Run>} */
  const runs = new Map();
  return {
    /** @param {Run} run */
    async save(run) { runs.set(run.id, run); return run; },
    /** @param {string} userId @param {string} runId */
    async get(userId, runId) {
      const run = runs.get(runId);
      if (!run) return null;
      if (run.userId !== userId) throw new AuthorizationError("Run belongs to another user");
      return run;
    },
    /** @param {string} userId */
    async list(userId) { return [...runs.values()].filter((r) => r.userId === userId); },
    /** @param {string} userId @param {string} runId */
    async remove(userId, runId) { await this.get(userId, runId); return runs.delete(runId); },
  };
}

export function createMemoryFileStore() {
  /** @type {Map<string, { id: string, userId: string, name: string, mime: string, size: number, text?: string }>} */
  const files = new Map();
  return {
    /** @param {{ id: string, userId: string, name: string, mime: string, size: number, text?: string }} file */
    async save(file) {
      if (/[\\/]|\.\./.test(file.name)) throw new AuthorizationError("Unsafe filename");
      files.set(file.id, file);
      return file;
    },
    /** @param {string} userId @param {string} id */
    async get(userId, id) {
      const f = files.get(id);
      if (!f) return null;
      if (f.userId !== userId) throw new AuthorizationError("File belongs to another user");
      return f;
    },
    /** @param {string} userId */
    async list(userId) { return [...files.values()].filter((f) => f.userId === userId); },
  };
}
