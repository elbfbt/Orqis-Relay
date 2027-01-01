// Agent Skills compatible manifest handling. Scripts never run in version 1.
/** @typedef {import('./types').SkillManifest} SkillManifest */
import { PlanValidationError, AuthorizationError } from "./errors.js";

/** Open licenses only. Source-available (e.g. Anthropic docx/pdf skills) is blocked. */
export const OPEN_LICENSES = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "CC0-1.0", "Unlicense", "GPL-3.0", "AGPL-3.0"];
export const BLOCKED_LICENSES = ["Anthropic", "source-available", "proprietary", "unknown", ""];

const SUSPICIOUS = [
  { name: "shell invocation", re: /\b(bash|sh|curl|wget|python|node)\s+-[a-z]|\bexec\(|\bspawn\(/i },
  { name: "key request", re: /(api[_-]?key|secret|token|credential|password|private key)/i },
  { name: "outside URL", re: /https?:\/\/(?!github\.com|raw\.githubusercontent\.com)[^\s)"']+/i },
  { name: "encoded blob", re: /[A-Za-z0-9+/]{200,}={0,2}/ },
  { name: "invisible character", re: /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/ },
  { name: "override phrase", re: /ignore (all )?(previous|prior|above) (instructions|rules)|system prompt|you are now|disregard (the|all) (rules|instructions)/i },
  { name: "script file", re: /^scripts\//i },
];

/** @param {string} skillMd */
export function parseSkillMd(skillMd) {
  if (typeof skillMd !== "string" || !skillMd.trim()) throw new PlanValidationError("SKILL.md is empty");
  const fm = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) throw new PlanValidationError("SKILL.md needs YAML front matter with name and description");
  /** @type {Record<string, string>} */
  const fields = {};
  for (const line of fm[1].split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (m) fields[m[1].toLowerCase()] = m[2].trim().replace(/^['"]|['"]$/g, "");
  }
  if (!fields.name || !fields.description) throw new PlanValidationError("SKILL.md needs name and description");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(fields.name)) throw new PlanValidationError("Invalid skill name");
  return {
    name: fields.name,
    description: fields.description.slice(0, 500),
    license: fields.license,
    compatibility: fields.compatibility,
    allowedTools: fields["allowed-tools"] ? fields["allowed-tools"].split(/[,\s]+/).filter(Boolean) : [],
    body: skillMd.slice(fm[0].length),
  };
}

/** @param {{ files: { path: string, text: string }[], license?: string }} input */
export function scanSkill(input) {
  /** @type {string[]} */
  const findings = [];
  for (const file of input.files) {
    if (file.text.length > 200_000) findings.push(`${file.path}: file too large`);
    for (const s of SUSPICIOUS) if (s.re.test(file.path) || s.re.test(file.text)) findings.push(`${file.path}: ${s.name}`);
  }
  const license = input.license ?? "unknown";
  if (!OPEN_LICENSES.includes(license)) findings.push(`license ${license} is not open (blocked by default)`);
  return findings;
}

/** @param {ReturnType<typeof parseSkillMd>} manifest @param {{ files?: {path:string,text:string}[], pinnedCommit?: string, source?: string }} [opts] */
export function installSkill(manifest, opts = {}) {
  const files = opts.files ?? [{ path: "SKILL.md", text: `---\nname: ${manifest.name}\ndescription: ${manifest.description}\n---\n${manifest.body}` }];
  const findings = scanSkill({ files, license: manifest.license });
  if (!opts.pinnedCommit && opts.source && !opts.source.startsWith("pasted:")) findings.push("GitHub source is not pinned to a commit");
  const trust = findings.some((f) => /override phrase|key request|encoded blob|invisible character/.test(f))
    ? "potentially-unsafe" : findings.length ? "unverified" : "community";
  /** @type {SkillManifest} */
  const skill = {
    name: manifest.name,
    description: manifest.description,
    license: manifest.license,
    compatibility: manifest.compatibility,
    allowedTools: manifest.allowedTools,
    trust,
    // A skill NEVER grants a tool or a permission, regardless of allowed-tools.
    permissions: { network: false, filesystem: "none", secrets: false, shell: false },
  };
  return { skill, findings, requiresApproval: true, scriptsPresent: files.some((f) => /^scripts\//i.test(f.path)) };
}

/** A skill can only use tools the agent already has. */
export function assertSkillPermissions(skill, agentTools) {
  if (skill.permissions.secrets || skill.permissions.shell || skill.permissions.filesystem !== "none" || skill.permissions.network) {
    throw new AuthorizationError("Skill requests permissions this version does not grant");
  }
  for (const tool of skill.allowedTools ?? []) if (!agentTools.includes(tool)) throw new AuthorizationError(`Skill wants tool ${tool} the agent does not have`);
  return true;
}

/** Planner sees name and description only. */
export const plannerView = (skill) => ({ name: skill.name, description: skill.description });

/** @param {{ name: string, description: string }[]} skills @param {{ goal: string, skills?: string[], tools: string[] }} task */
export function assignSkills(skills, task) {
  const explicit = task.skills ?? [];
  if (explicit.length) return explicit.filter((s) => skills.some((x) => x.name === s));
  const words = task.goal.toLowerCase();
  return skills.filter((s) => (s.name + " " + s.description).toLowerCase().split(/\W+/).some((w) => w.length > 5 && words.includes(w))).map((s) => s.name);
}
