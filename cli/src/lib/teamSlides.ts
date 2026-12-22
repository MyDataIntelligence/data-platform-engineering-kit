// The team's own PowerPoint for the decks dpek makes (dpek workshop session, dpek demo slides), and writing a deck to disk.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import type { House } from "./sessionDeck.js";

/** The template file: --template, else team.yaml workshop.slides (a path in the repository); undefined: dpek's own look. */
export async function slidesTemplate(ctx: Ctx, given?: string): Promise<string | undefined> {
  let template: string | undefined;
  if (given !== undefined) template = resolve(ctx.cwd, given);
  else {
    const { loadTeamNear } = await import("./team.js");
    const named = loadTeamNear(ctx.cwd).workshop?.slides?.trim();
    if (named) {
      const { repoRoot } = await import("./git.js");
      template = resolve(repoRoot(ctx.cwd), named);
    }
  }
  if (template && !existsSync(template)) throw new DpekError(`the PowerPoint template ${template} is not there (${given !== undefined ? "--template" : "team.yaml workshop.slides"})`);
  return template;
}

/** Makes the deck (`draw`), puts it in the team's PowerPoint when there is one, and writes it. */
export async function writeDeck(file: string, template: string | undefined, draw: (house?: House) => Promise<Buffer>): Promise<void> {
  const { houseOf, intoTemplate } = await import("./sessionTemplate.js");
  const own = template ? readFileSync(template) : undefined;
  let bytes = await draw(own && (await houseOf(own, basename(template!))));
  if (own) bytes = await intoTemplate(own, bytes, basename(template!));
  try {
    writeFileSync(file, bytes);
  } catch (e) {
    if (["EBUSY", "EPERM", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) throw new DpekError(`${file} cannot be written: close it in PowerPoint first`);
    throw e;
  }
}
