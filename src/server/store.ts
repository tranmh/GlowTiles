import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { getBuiltinPattern, getLayoutPreset, UNSAVED, type CustomPatternDef, type Layout } from '../engine/index.js';
import { log } from './config.js';
import { customPatternSchema, describeIssues, layoutSchema } from './schemas.js';

const SAFE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 64;

const isPattern = (id: string) => getBuiltinPattern(id) !== undefined;
const isPreset = (id: string) => id === UNSAVED || getLayoutPreset(id) !== undefined;

/** Ids double as file names, so only lower-case letters, digits and single hyphens are allowed. */
export function isSafeId(id: string): boolean {
  return id.length <= MAX_ID_LENGTH && SAFE_ID.test(id);
}

function toId(name: string, prefix: string, isBuiltin: (id: string) => boolean): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  // Names without any Latin letter or digit still need a stable, distinct id.
  const id = slug || `${prefix}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
  return isBuiltin(id) ? `custom-${id}` : id;
}

/** Derives a valid id from a display name. It never equals the id of a built-in pattern. */
export const idFromName = (name: string): string => toId(name, 'pattern', isPattern);
/** The same for layouts and their presets. */
export const layoutIdFromName = (name: string): string => toId(name, 'layout', isPreset);

/** Written to one side first, so that a crash cannot leave half a file. */
function writeJson(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** A folder with one JSON file per item, named after its id. */
class JsonStore<T extends { id: string; name: string }> {
  private readonly items = new Map<string, T>();

  constructor(
    private readonly dir: string,
    private readonly noun: string,
    schema: z.ZodType<T>,
    private readonly isBuiltin: (id: string) => boolean,
  ) {
    let files: string[] = [];
    try {
      files = readdirSync(this.dir).filter((f) => f.endsWith('.json')).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    for (const file of files) {
      try {
        const parsed = schema.safeParse(JSON.parse(readFileSync(join(this.dir, file), 'utf8')));
        if (!parsed.success) throw new Error(describeIssues(parsed.error));
        this.assertUsableId(parsed.data.id);
        if (`${parsed.data.id}.json` !== file) throw new Error(`its id "${parsed.data.id}" does not match the file name`);
        this.items.set(parsed.data.id, parsed.data);
      } catch (e) {
        log(`Ignoring saved ${noun} ${file}: ${(e as Error).message}`);
      }
    }
  }

  list(): T[] {
    return [...this.items.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): T | undefined {
    return this.items.get(id);
  }

  /** Creates the item or replaces the one with the same id. */
  save(item: T): void {
    this.assertUsableId(item.id);
    mkdirSync(this.dir, { recursive: true });
    writeJson(this.file(item.id), item);
    this.items.set(item.id, item);
  }

  /** Returns false if there is no such item. */
  delete(id: string): boolean {
    if (!this.items.has(id)) return false;
    rmSync(this.file(id), { force: true });
    return this.items.delete(id);
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private assertUsableId(id: string): void {
    if (!isSafeId(id)) {
      throw new Error(`Invalid ${this.noun} id "${id.slice(0, 80)}": use lower-case letters, digits and hyphens`);
    }
    if (this.isBuiltin(id)) throw new Error(`"${id}" is a built-in ${this.noun} and cannot be replaced`);
  }
}

/** Saved custom patterns in `<dataDir>/patterns`. */
export class PatternStore extends JsonStore<CustomPatternDef> {
  constructor(dataDir: string) {
    super(join(dataDir, 'patterns'), 'pattern', customPatternSchema, isPattern);
  }
}

/** Saved layouts in `<dataDir>/layouts`, and the current one, which survives a restart. */
export class LayoutStore extends JsonStore<Layout> {
  private readonly currentFile: string;

  constructor(private readonly dataDir: string) {
    super(join(dataDir, 'layouts'), 'layout', layoutSchema, isPreset);
    this.currentFile = join(dataDir, 'current-layout.json');
  }

  loadCurrent(): Layout | null {
    try {
      const parsed = layoutSchema.safeParse(JSON.parse(readFileSync(this.currentFile, 'utf8')));
      if (parsed.success) return parsed.data;
      log(`Ignoring current-layout.json: ${describeIssues(parsed.error)}`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log(`Ignoring current-layout.json: ${(e as Error).message}`);
    }
    return null;
  }

  /** A failure is only logged: the layout still works until the server ends. */
  saveCurrent(layout: Layout): void {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      writeJson(this.currentFile, layout);
    } catch (e) {
      log(`Cannot remember the current layout: ${(e as Error).message}`);
    }
  }
}
