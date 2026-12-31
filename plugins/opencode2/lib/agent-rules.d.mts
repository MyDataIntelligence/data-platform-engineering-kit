import type { Prefs } from "../../../cli/src/lib/prefs.js";
export function agentRuleFiles(env: NodeJS.ProcessEnv): string[];
export function withBlock(current: string, rules: string[]): string;
export function syncAgentFiles(env: NodeJS.ProcessEnv, p: Prefs): string[];
export function opencodeRuleIds(env: NodeJS.ProcessEnv, p: Prefs): number[];
