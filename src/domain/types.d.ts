/**
 * Orqis Relay domain types. Runtime modules are JavaScript (Workers + Node test
 * compatible) and import these types with JSDoc `import()` so there is no build
 * step between source and deploy.
 */

export type UserId = string;
export type ProviderId = "groq" | "openrouter" | "gemini" | (string & {});
export type Role = "owner" | "guest";

export interface Principal {
  userId: UserId;
  role: Role;
  sessionId: string;
  expiresAt: number;
}

/** Opaque, user-scoped credential map: provider id -> secret. Never serialised. */
export type CredentialMap = Record<string, string>;

export interface ProviderConfigView {
  provider: ProviderId;
  enabled: boolean;
  scope: "session" | "persistent";
  credentialReference: string;
  /** "Your API key" is shown in the UI; the key itself never is. */
  credentialLabel: "Your API key";
}

export interface CostPolicy {
  zeroCostMode: true;
  neverUsePaidModels: true;
  neverExceedFreeInfrastructure: true;
  queueWhenExhausted: true;
}

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  model: string;
  name: string;
  freeTier: true;
  context: number;
  vision: boolean;
  effort: boolean;
  trainsOnData: boolean;
  limits: { rpm: number; rpd: number; tpm: number; tpd: number } | null;
  dateChecked: string;
  /** Provider-reported pricing is not assumed; see FREE_LIMITS.md. */
  priceKnownFree: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  type: "llm";
  freeTier: boolean;
  requiresPayment: boolean;
  cost: { mode: "free" | "paid"; hardLimit: boolean };
  capabilities: { streaming: boolean; structuredOutput: boolean; tools: boolean };
}

export type ProviderStatus = "AVAILABLE" | "LIMITED" | "EXHAUSTED" | "UNAVAILABLE" | "UNKNOWN";

export interface ProviderQuota {
  provider: ProviderId;
  requestsUsed: number;
  requestsRemaining: number;
  tokensUsed: number;
  resetAt: number;
  status: ProviderStatus;
  reported: boolean;
}

export interface LLMRequest {
  model: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LLMResponse { text: string; usage?: { input: number; output: number }; model: string }

export interface LLMProvider {
  id: string;
  listModels(): Promise<ModelInfo[]>;
  generate(request: LLMRequest): Promise<LLMResponse>;
  getQuota(): Promise<ProviderQuota>;
}

export type AgentState =
  | "QUEUED" | "RUNNING" | "WAITING" | "VALIDATING" | "COMPLETED" | "FAILED" | "RETRYING" | "CANCELLED"
  | "PENDING" | "READY" | "WAITING_QUOTA" | "CHECKING" | "VERIFYING" | "PASSED" | "UNRESOLVED" | "BLOCKED";

export interface Agent {
  id: string;
  userId: UserId;
  name: string;
  role: string;
  model: string;
  provider: ProviderId;
  task: string;
  skills: string[];
  tools: string[];
  compute: { cpu: number; ramMb: number; gpu: boolean; timeoutSeconds: number };
  permissions: { network: boolean; filesystem: "none" | "workspace-only"; secrets: false };
  dependencies: string[];
  priority: "low" | "normal" | "high";
  maxRetries: number;
  validationRequired: boolean;
  state: AgentState;
  retries: number;
  locked?: string[];
}

export interface Task {
  id: string;
  role: string;
  goal: string;
  needs: string[];
  skills: string[];
  tools: string[];
  require: string[];
  maxRetries: number;
  model?: string;
  locked?: string[];
  state: AgentState;
  attempts: number;
  score?: number;
  retryFields?: string[];
}

export type EventType =
  | "agent.created" | "agent.started" | "agent.status_changed" | "agent.waiting"
  | "agent.completed" | "agent.failed" | "agent.retrying"
  | "task.created" | "task.started" | "task.completed" | "task.failed"
  | "tool.started" | "tool.completed" | "tool.failed"
  | "skill.loaded" | "skill.denied" | "skill.failed"
  | "validation.started" | "validation.passed" | "validation.failed"
  | "workflow.started" | "workflow.paused" | "workflow.completed" | "workflow.failed" | "workflow.cancelled"
  | "provider.quota_warning" | "provider.quota_exhausted" | "provider.unavailable"
  | "compute.requested" | "compute.assigned" | "compute.started" | "compute.completed" | "compute.failed"
  | "run.plan_ready" | "quota.waiting";

/** Operational telemetry only. `summary` is always written by application code. */
export interface OrqisEvent {
  seq: number;
  ts: number;
  runId: string;
  type: EventType;
  taskId?: string;
  summary: string;
  data?: Record<string, unknown>;
}

export interface ValidationResult {
  passed: boolean;
  score: number;
  reasons: string[];
  failedFields: string[];
  reworkRequired: boolean;
}

export interface Claim {
  id: string;
  field: string;
  value: string;
  sourceId?: string;
  quote?: string;
}

export interface Run {
  id: string;
  userId: UserId;
  objective: string;
  mode: "auto" | "manual" | "hybrid";
  status: "PLANNING" | "AWAITING_APPROVAL" | "RUNNING" | "PAUSED_QUOTA" | "SYNTHESIZING"
    | "COMPLETED" | "COMPLETED_WITH_GAPS" | "PARTIALLY_COMPLETED" | "FAILED" | "CANCELLED";
  startedAt: number;
  completedAt?: number;
  tasks: Task[];
  events: OrqisEvent[];
  claims: Claim[];
  unresolved: string[];
  finalResult?: string;
}

export interface ComputeCapabilities {
  cpu: boolean; gpu: boolean; python: boolean; browser: boolean; longRunning: boolean;
  maxCpu: number; maxRamMb: number; maxRuntimeSeconds: number;
}

export interface ComputeJobRequest {
  jobId: string;
  userId: UserId;
  runId: string;
  type: string;
  requirements: { cpu: number; ramMb: number; gpu: boolean; timeoutSeconds: number };
  inputArtifacts: string[];
  permissions: { network: boolean; filesystem: "none" | "workspace-only"; secrets: false };
}

export type ComputeJobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED" | "TIMEOUT";

export interface ComputeJob extends ComputeJobRequest {
  providerId: string;
  status: ComputeJobStatus;
  submittedAt: number;
  completedAt?: number;
  errorCode?: string;
}

export interface ComputeUsage { providerId: string; cpuReserved: number; ramMbReserved: number; activeJobs: number }

export interface ComputeProvider {
  id: string;
  enabled: boolean;
  capabilities(): ComputeCapabilities;
  submitJob(request: ComputeJobRequest): Promise<ComputeJob>;
  getJobStatus(jobId: string): Promise<ComputeJobStatus>;
  cancelJob(jobId: string): Promise<void>;
  getUsage(): Promise<ComputeUsage>;
  health(): Promise<"ONLINE" | "DEGRADED" | "OFFLINE" | "BUSY" | "UNKNOWN">;
}

export interface SkillManifest {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  trust: "trusted" | "community" | "unverified" | "potentially-unsafe";
  permissions: { network: boolean; filesystem: "none" | "workspace-only"; secrets: false; shell: false };
}

export type ErrorClass = "retryable" | "non-retryable" | "requires-user-action" | "quota-exhausted";
