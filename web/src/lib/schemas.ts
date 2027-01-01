// Client-side input validation mirrors the server's zod-free validation.
import { z } from "zod";

export const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(100_000),
  model: z.string().max(120).optional(),
  attachments: z.array(z.object({ name: z.string(), tokens: z.number() })).max(8).optional(),
});
export const chatRequestSchema = z.object({
  messages: z.array(messageSchema).min(1).max(40),
  ids: z.array(z.string().max(60)).min(1).max(5),
  mode: z.enum(["chat", "battle"]),
  effort: z.enum(["low", "medium", "high"]).optional(),
});
export const providerConfigSchema = z.object({
  provider: z.enum(["groq", "openrouter", "gemini"]),
  apiKey: z.string().min(8).max(512),
  persist: z.boolean().optional(),
});
export const planTaskSchema = z.object({
  id: z.string().min(1).max(60),
  role: z.string().min(1).max(60),
  goal: z.string().min(1).max(2000),
  needs: z.array(z.string()).max(8).default([]),
  skills: z.array(z.string()).max(8).default([]),
  tools: z.array(z.string()).max(8).default([]),
  require: z.array(z.string()).max(12).default([]),
  maxRetries: z.number().int().min(0).max(2).default(2),
  state: z.string().default("PENDING"),
  attempts: z.number().int().default(0),
});
export const runRequestSchema = z.object({
  objective: z.string().min(3).max(4000),
  mode: z.enum(["auto", "manual", "hybrid"]),
  plan: z.array(planTaskSchema).min(1).max(8),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type RunRequest = z.infer<typeof runRequestSchema>;
