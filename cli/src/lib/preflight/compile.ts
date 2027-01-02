import { DpekError } from "../errors.js";
import { evalCondition, type ConditionState } from "./expr.js";

/** Azure inserts either a sequence of steps or a mapping of parameters. Do not lose an unknown arm. */
const arm = /^\$\{\{\s*(?:(if|elseif)\s+([\s\S]+?)|(else))\s*\}\}$/i;
export class Conditional {
  private chosen?: boolean;
  constructor(private readonly state: ConditionState, private readonly file: string) {}

  include(key: string): boolean {
    const m = arm.exec(key.trim());
    if (!m) throw new DpekError(`${this.file}: unsupported template expression ${key}`);
    const kind = (m[1] || m[3]).toLowerCase();
    if (kind === "if") this.chosen = false;
    else if (this.chosen === undefined) throw new DpekError(`${this.file}: ${kind} without an if`);
    if (kind === "else") {
      const result = !this.chosen;
      this.chosen = undefined;
      return result;
    }
    if (this.chosen) return false;
    const c = evalCondition(m[2], this.state);
    if (c.value === undefined) throw new DpekError(`${this.file}: ${key} — ${c.reason}`);
    return (this.chosen = c.value);
  }

  end(): void { this.chosen = undefined; }
}

export function compileMapping(values: Record<string, unknown>, state: ConditionState, file: string): Record<string, unknown> {
  const branch = new Conditional(state, file);
  const out: Record<string, unknown> = Object.create(null);
  const put = (k: string, v: unknown) => {
    if (Object.hasOwn(out, k)) throw new DpekError(`${file}: duplicate template parameter ${k}`);
    out[k] = v;
  };
  for (const [k, v] of Object.entries(values)) {
    if (!k.trim().startsWith("$" + "{{")) {
      branch.end();
      put(k, v);
    } else if (branch.include(k)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new DpekError(`${file}: expected a mapping under ${k}`);
      for (const [name, value] of Object.entries(compileMapping(v as Record<string, unknown>, state, file))) put(name, value);
    }
  }
  return out;
}
