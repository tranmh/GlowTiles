import { z } from 'zod';
import {
  LAYOUT_LIMITS,
  LIMITS,
  SHAPE_IDS,
  SHUFFLE_FROM,
  SHUFFLE_WHAT,
  validatePanels,
  validateParams,
  type ClientMessage,
  type CustomPatternDef,
  type Layout,
  type ParamSpecs,
  type ShapeId,
} from '../engine/index.js';

export const paramsSchema = z.record(z.string(), z.union([z.number(), z.string(), z.boolean()]));

const description = z.string().max(300).default('');
const paramSpecSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('number'),
    description,
    default: z.number(),
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional().describe('Slider step; a step of 1 rounds values to integers'),
  }),
  z.object({
    type: z.literal('color'),
    description,
    default: z.string().describe('"#rrggbb" or a colour name'),
  }),
  z.object({
    type: z.literal('select'),
    description,
    default: z.string(),
    options: z.array(z.string().max(100)).min(1).max(50),
  }),
  z.object({ type: z.literal('boolean'), description, default: z.boolean() }),
  z.object({
    type: z.literal('text'),
    description,
    default: z.string(),
    maxLength: z.number().int().min(1).max(LIMITS.maxTextLength).default(100),
  }),
]);
export const paramSpecsSchema = z.record(z.string(), paramSpecSchema);

/** Problems that the schema cannot express: names, and defaults that do not fit their own spec. */
export function checkParamSpecs(specs: ParamSpecs): string[] {
  const names = Object.keys(specs);
  if (names.length > 20) return ['A pattern can declare at most 20 params'];
  return names.flatMap((name) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(name)) {
      return [`Invalid param name "${name.slice(0, 40)}": use letters, digits and _ only, starting with a letter`];
    }
    return validateParams(specs, { [name]: specs[name].default }).map((p) => `${p} (its default is not valid)`);
  });
}

export const nameSchema = z.string().trim().min(1).max(60);
export const codeSchema = z.string().min(1).max(LIMITS.maxCodeLength);

/** Contents of a pattern file. The object is JSON-compatible with CustomPatternDef. */
export const customPatternSchema: z.ZodType<CustomPatternDef> = z
  .object({ id: z.string(), name: nameSchema, description, code: codeSchema, params: paramSpecsSchema.optional() })
  .superRefine((def, ctx) => {
    for (const message of checkParamSpecs(def.params ?? {})) ctx.addIssue({ code: 'custom', message });
  });

export const shapeSchema = z.enum(SHAPE_IDS as [ShapeId, ...ShapeId[]]);
const panelsSchema = z
  .array(z.object({ id: z.string(), shape: shapeSchema, x: z.number(), y: z.number(), rotation: z.number() }))
  .max(LAYOUT_LIMITS.maxPanels);

/** Contents of a layout file. */
export const layoutSchema: z.ZodType<Layout> = z
  .object({ id: z.string(), name: nameSchema, params: paramsSchema.optional(), panels: panelsSchema })
  .superRefine((layout, ctx) => {
    for (const message of validatePanels(layout.panels)) ctx.addIssue({ code: 'custom', message });
  });

export const clientMessageSchema: z.ZodType<ClientMessage> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('play'), patternId: z.string(), params: paramsSchema.optional() }),
  z.object({ type: z.literal('setParams'), params: paramsSchema }),
  z.object({
    type: z.literal('setOptions'),
    options: z.object({
      speed: z.number().optional(),
      brightness: z.number().optional(),
      color: z.string().nullable().optional(),
      shuffle: z.boolean().optional(),
      shuffleSeconds: z.number().optional(),
      shuffleWhat: z.enum(SHUFFLE_WHAT).optional(),
      shuffleFrom: z.enum(SHUFFLE_FROM).optional(),
    }),
  }),
  z.object({ type: z.literal('deletePattern'), patternId: z.string() }),
  z.object({ type: z.literal('clear') }),
  z.object({ type: z.literal('useLayout'), layoutId: z.string(), params: paramsSchema.optional() }),
  z.object({ type: z.literal('setPanels'), panels: panelsSchema }),
  z.object({ type: z.literal('saveLayout'), name: nameSchema }),
  z.object({ type: z.literal('deleteLayout'), layoutId: z.string() }),
  z.object({
    type: z.literal('patternError'),
    revision: z.number(),
    error: z.object({
      kind: z.enum(['syntax', 'runtime']),
      message: z.string().transform((s) => s.slice(0, 1000)),
      line: z.number().optional(),
      column: z.number().optional(),
      time: z.number().optional(),
    }),
  }),
]);

/** One line per problem, at most five, for error messages. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}
