import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  attach,
  freePorts,
  isColor,
  LAYOUT_LIMITS,
  LIMITS,
  SHUFFLE_FROM,
  SHUFFLE_WHAT,
  neighboursOf,
  nextPanelId,
  portsOf,
  SHAPES,
  WALL_API_DOC,
  type CustomPatternDef,
  type Layout,
  type Panel,
  type PanelColor,
  type Playback,
  type ShapeId,
} from '../engine/index.js';
import { VERSION } from './config.js';
import { describeError, MAX_SNAPSHOT_TIME, takeSnapshot, validatePattern } from './sandbox.js';
import { checkParamSpecs, codeSchema, nameSchema, paramSpecsSchema, paramsSchema, shapeSchema } from './schemas.js';
import { RequestError, type WallState } from './state.js';
import { idFromName } from './store.js';

export interface McpContext {
  state: WallState;
  /** Where the viewer can be opened, including the token if one is needed. */
  viewerUrl: () => string;
  /** Number of browser pages showing the wall. */
  viewerCount: () => number;
}

const SHAPE_DOC = Object.values(SHAPES)
  .map(({ id, name, family, ports, zones }) => {
    const angles = ports.map((p, i) => `${i}:${Math.round(((p.angle % 360) + 360) % 360)}°`).join(' ');
    return `  ${id.padEnd(17)}${name} (${family}), ${zones.length} zone${zones.length > 1 ? 's' : ''}; ports ${angles}`;
  })
  .join('\n');

const LAYOUT_DOC = `LAYOUTS
Panels are placed by their centre in millimetres (x right, y up) with a rotation in degrees counter-clockwise.
It is easier to attach them to each other by ports: { shape, attachTo: <panel id>, port: <port of that panel> }.
The position and rotation then follow. Optional are ownPort (which port of the new panel goes there; by default it is turned as little as possible, so attached hexagons and squares all have the same rotation; the free end of an attached light bar is its port 0) and,
at the end of a light bar only, turn (-120, -60, 0, 60, 120: deviation from straight on). Several bars can share one end.
Shapes, with their ports and the directions these face at rotation 0:
${SHAPE_DOC}
Ports 3-8 of a triangle are the quarter points of its sides, where mini triangles and hexagons fit in pairs.
get_layout lists the free ports of each panel with the directions they face now. Panels must not overlap.`;

const INSTRUCTIONS = `GlowTiles is a virtual wall of Nanoleaf-style light panels that the user watches in a browser. Use these tools to show whatever the user asks for, and to arrange the panels.
- For something common, use a built-in: list_patterns, then play_pattern with params.
- For anything else that moves or glows, write code with create_pattern. It is tested first; if it fails, fix the reported error and call it again.
- Use set_panels for fixed colours of single panels (ids from get_layout), show_frames for short sequences of them.
- To rearrange the wall, use set_layout with a preset, a saved layout or your own panels, and edit_layout for changes. Do this only if the user asks for it: the layout may be their own work. Offer to save it with set_layout's or edit_layout's save_as before replacing an unsaved one.
- Everything you show stays until something else is requested. Only in shuffle mode, which is on at first, the wall changes at random every shuffleSeconds: the pattern, the layout or both (shuffleWhat), chosen from the presets, the saved ones or both (shuffleFrom). Showing something switches shuffle off, and so does changing the layout if shuffle changes layouts; set_options switches it on again.
- Check your own work with get_snapshot. If the user sees nothing, give them the address from get_viewer_url.

${LAYOUT_DOC}

${WALL_API_DOC}`;

const SHUFFLED = { patterns: 'pattern', layouts: 'layout', both: 'pattern and layout' } as const;

const idSchema = z.union([z.string(), z.number()]).transform(String);

// Deliberately not validated by the schema, only described: it would list every wrong value of up to
// 100,000 colours, whereas checkColors reports the first few problems.
const panelColorSchema = z.any().meta({
  type: 'object',
  properties: {
    panel: { type: 'string', description: 'Panel id, see get_layout' },
    zone: { type: 'integer', minimum: 0, maximum: 5, description: 'Only one zone of a line (0-1) or elements-hexagon (0-5). Default: the whole panel' },
    color: {
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }],
      description: '"#rrggbb", a colour name such as "red", or [r,g,b] with 0-255 each',
    },
  },
  required: ['panel', 'color'],
});

const placeFields = {
  x: z.number().optional().describe('Centre in mm, to the right'),
  y: z.number().optional().describe('Centre in mm, up'),
  rotation: z.number().optional().describe('Degrees counter-clockwise'),
  attachTo: idSchema.optional().describe('Id of the panel to attach it to, instead of x, y and rotation'),
  port: z.number().int().min(0).optional().describe('Port of that panel'),
  ownPort: z.number().int().min(0).optional().describe('Port of this panel that goes there. Default: the one that turns it least'),
  turn: z.number().optional().describe('Only at the end of a line: -120, -60, 0, 60 or 120'),
};
const newPanelSchema = z.object({
  id: idSchema.optional().describe('Letters, digits, _ and -. Default: the next free number, in the order of this list'),
  shape: shapeSchema,
  ...placeFields,
});
const movedPanelSchema = z.object({ id: idSchema, ...placeFields });
type Place = Omit<z.infer<typeof movedPanelSchema>, 'id'>;

/** Where a panel goes. `current` is its present place, if it has one. */
function placePanel(id: string, shape: ShapeId, place: Place, others: readonly Panel[], current?: Panel): Panel {
  const { attachTo, port, ownPort, turn } = place;
  if (attachTo === undefined) {
    if (port !== undefined || ownPort !== undefined || turn !== undefined) {
      throw new RequestError(`Panel "${id}": port, ownPort and turn need attachTo`);
    }
    if (!current && others.length && (place.x === undefined || place.y === undefined)) {
      throw new RequestError(`Panel "${id}": give either x and y, or attachTo and port`);
    }
    return { id, shape, x: place.x ?? current?.x ?? 0, y: place.y ?? current?.y ?? 0, rotation: place.rotation ?? current?.rotation ?? 0 };
  }
  if (place.x !== undefined || place.y !== undefined || place.rotation !== undefined) {
    throw new RequestError(`Panel "${id}": give either x, y and rotation, or attachTo and port, not both`);
  }
  const target = others.find((p) => p.id === attachTo);
  if (!target) throw new RequestError(`Panel "${id}": there is no panel "${attachTo}" to attach it to (it must come earlier in the list)`);
  if (port === undefined) throw new RequestError(`Panel "${id}": attachTo needs a port`);
  try {
    return attach(target, { id, shape, port, ownPort, turn });
  } catch (e) {
    throw new RequestError(`Panel "${id}": ${(e as Error).message}`);
  }
}

function addPanels(panels: Panel[], added: readonly z.infer<typeof newPanelSchema>[]): Panel[] {
  // Automatic ids must not take one that is given further down.
  const reserved = added.flatMap((p) => (p.id === undefined ? [] : [{ id: p.id }]));
  const out = [...panels];
  for (const { id = nextPanelId([...out, ...reserved]), shape, ...place } of added) out.push(placePanel(id, shape, place, out));
  return out;
}

const brief = (value: unknown) => String(JSON.stringify(value)).slice(0, 60);

function checkColors(frames: unknown[][], layout: Layout, where: (frame: number, index: number) => string): PanelColor[][] {
  const total = frames.reduce((n, f) => n + f.length, 0);
  if (total > LIMITS.maxTotalColors) {
    throw new RequestError(`Too many colours: ${total} in total, at most ${LIMITS.maxTotalColors}. Use create_pattern instead.`);
  }
  const zones = new Map(layout.panels.map((p) => [p.id, SHAPES[p.shape].zones.length]));
  const problems: string[] = [];
  const checked = frames.map((frame, f) =>
    frame.map((entry, i): PanelColor => {
      const { panel, zone, color } = (entry ?? {}) as PanelColor;
      const id = typeof panel === 'number' ? String(panel) : panel;
      if (problems.length < 5) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          problems.push(`${where(f, i)}: must be an object {panel, color}, not ${brief(entry)}`);
        } else {
          const count = zones.get(id);
          if (count === undefined) problems.push(`${where(f, i)}: there is no panel ${brief(panel)}, see get_layout`);
          else if (zone !== undefined && !(Number.isInteger(zone) && zone >= 0 && zone < count)) {
            problems.push(`${where(f, i)}: panel "${id}" has ${count === 1 ? 'only zone 0' : `the zones 0-${count - 1}`}, not ${brief(zone)}`);
          }
          if (!isColor(color)) problems.push(`${where(f, i)}: invalid color ${brief(color)}`);
        }
      }
      // Without any further properties, because this goes to every viewer.
      return { panel: id, ...(zone !== undefined && { zone }), color };
    }),
  );
  if (problems.length) throw new RequestError(problems.slice(0, 5).join('\n'));
  return checked;
}

/** Later entries win, also over single zones, so the drawing never has more than one entry per zone. */
function mergeColors(colors: readonly PanelColor[]): PanelColor[] {
  const merged = new Map<string, PanelColor>();
  for (const c of colors) {
    if (c.zone === undefined) for (let i = 0; i < 6; i++) merged.delete(`${c.panel} ${i}`);
    const key = `${c.panel} ${c.zone ?? ''}`;
    // Deleted first, because the order matters: a zone set before its panel would be painted over.
    merged.delete(key);
    merged.set(key, c);
  }
  return [...merged.values()];
}

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });

/** Runs a tool and turns problems into results that the model can read and act on. */
function run(action: () => string): CallToolResult {
  try {
    return text(action());
  } catch (e) {
    return { ...text((e as Error).message), isError: true };
  }
}

function describeSource({ source }: Playback): string {
  switch (source.kind) {
    case 'builtin':
      return `built-in pattern "${source.patternId}", params set: ${JSON.stringify(source.params)}`;
    case 'custom':
      return `custom pattern "${source.pattern.name}" (${source.pattern.id}), params set: ${JSON.stringify(source.params)}`;
    case 'frames':
      return `${source.frames.length} frames at ${source.fps} fps, ${source.loop ? 'looping' : 'played once'}`;
    case 'panels':
      return source.panels.length ? `static drawing with ${source.panels.length} colours` : 'nothing (dark wall)';
  }
}

function describeLayout({ id, name, panels }: Layout): string {
  const counts = new Map<string, number>();
  for (const { shape } of panels) counts.set(shape, (counts.get(shape) ?? 0) + 1);
  return `"${name}" (${id}), ${panels.length} panels: ${[...counts].map(([shape, n]) => `${n} ${shape}`).join(', ')}`;
}

function listPanels({ panels }: Layout): string {
  const neighbours = neighboursOf(panels);
  return panels
    .map((p, i) => {
      const ports = portsOf(p);
      const free = freePorts(p, panels).map((n) => `${n}:${Math.round(ports[n].angle) % 360}°`);
      return (
        `${p.id}: ${p.shape} x=${Math.round(p.x)} y=${Math.round(p.y)} rotation=${Math.round(p.rotation)}` +
        ` | neighbours ${neighbours[i].map((n) => panels[n].id).join(',') || 'none'} | free ports ${free.join(' ') || 'none'}`
      );
    })
    .join('\n');
}

/** Creates an MCP server for one client connection. All of them share the state in `context`. */
export function createMcpServer({ state, viewerUrl, viewerCount }: McpContext): McpServer {
  const server = new McpServer({ name: 'glowtiles', version: VERSION }, { instructions: INSTRUCTIONS });

  /** Things that keep the user from seeing the result. */
  const visibilityNotes = () => {
    const { speed, brightness } = state.nowPlaying.options;
    return [
      viewerCount() === 0 && `No viewer is open. The user can open ${viewerUrl()}`,
      speed === 0 && 'The animation is paused because the speed option is 0.',
      brightness === 0 && 'The wall is dark because the brightness option is 0.',
    ];
  };
  const withNotes = (message: string, notes: (string | false)[]) => [message, ...notes.filter(Boolean)].join('\n');

  const SHUFFLE_ENDED = 'Shuffle was on and is now off; turn it back on with set_options.';

  /**
   * Shows something on request, which must switch shuffle off. Adds to the returned message what the model
   * should know: that shuffle is off now, that nobody is looking, or that the options hide the picture.
   */
  const show = (start: () => string): string => {
    const shuffled = state.nowPlaying.options.shuffle;
    const message = start();
    return withNotes(message, [shuffled && SHUFFLE_ENDED, ...visibilityNotes()]);
  };

  server.registerTool(
    'list_patterns',
    {
      title: 'List patterns',
      description: 'Lists the built-in patterns and the saved custom patterns with their ids and params.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => JSON.stringify({ patterns: state.patterns })),
  );

  server.registerTool(
    'play_pattern',
    {
      title: 'Play pattern',
      description:
        'Starts a built-in or saved custom pattern from the beginning. Params that are not given have their defaults. See list_patterns for ids and params.',
      inputSchema: {
        id: z.string().describe('Pattern id, e.g. "aurora"'),
        params: paramsSchema.optional().describe('Param values by name, e.g. {"color": "red"}'),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ id, params }) => run(() => show(() => `Now playing "${state.play(id, params, true).name}".`)),
  );

  server.registerTool(
    'set_options',
    {
      title: 'Set options',
      description:
        'Changes speed, brightness, base colour or shuffle mode without restarting the animation. These options stay in effect for all following patterns. ' +
        '`params` changes params of the running pattern only.',
      inputSchema: {
        speed: z.number().min(0).max(LIMITS.maxSpeed).optional().describe('Time multiplier; 1 is normal, 0 pauses'),
        brightness: z.number().min(0).max(1).optional(),
        color: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Base colour ("#rrggbb" or a name) for every pattern that has a `color` param; null returns to each pattern\'s own colours',
          ),
        shuffle: z
          .boolean()
          .optional()
          .describe('Shuffle mode: change to something else, chosen at random, every shuffleSeconds. Showing something switches it off'),
        shuffleSeconds: z
          .number()
          .min(LIMITS.minShuffleSeconds)
          .max(LIMITS.maxShuffleSeconds)
          .optional()
          .describe('Time between two changes in shuffle mode, in seconds'),
        shuffleWhat: z
          .enum(SHUFFLE_WHAT)
          .optional()
          .describe('What shuffle changes. Layouts change only while the current one is a preset or saved: an unsaved one is never replaced'),
        shuffleFrom: z
          .enum(SHUFFLE_FROM)
          .optional()
          .describe('What shuffle chooses from, for patterns and layouts alike: "presets" are the built-in ones, "saved" those of the user'),
        params: paramsSchema.optional().describe('Params of the running pattern to change, e.g. {"color": "red"}'),
      },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ params, ...options }) =>
      run(() => {
        state.setOptions(options, params);
        return `Options are now ${JSON.stringify(state.nowPlaying.options)}. The wall shows: ${describeSource(state.nowPlaying)}.`;
      }),
  );

  server.registerTool(
    'create_pattern',
    {
      title: 'Create pattern',
      description:
        'Creates an animation from JavaScript code and plays it immediately. `code` is the BODY of render(wall, t, dt, state, params), called about 30 times per second; ' +
        'the server instructions describe the wall API and helpers. Usually it is one wall.paint((zone) => color) that computes each colour from zone.x, zone.y and t. y is up. ' +
        'The first seconds are tried out before playing: on an error nothing changes and the error is returned. ' +
        'With save: true the pattern is also added to the picker; the same name replaces an earlier version.',
      inputSchema: {
        name: nameSchema.describe('Short display name, e.g. "Red comet"'),
        description: z.string().max(300).default('').describe('One sentence about what it shows'),
        code: codeSchema.describe('Body of render(wall, t, dt, state, params)'),
        params: paramSpecsSchema
          .optional()
          .describe(
            'Optional params that the user can adjust in the viewer, e.g. {"color": {"type": "color", "default": "red", "description": "Main colour"}}. The code reads params.color',
          ),
        save: z.boolean().default(false).describe('Keep the pattern permanently'),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ name, description, code, params, save }) =>
      run(() => {
        const pattern: CustomPatternDef = { id: idFromName(name), name, description, code, ...(params && { params }) };
        const problems = checkParamSpecs(params ?? {});
        if (problems.length) throw new RequestError(problems.join('\n'));
        const result = validatePattern(pattern, state.nowPlaying.layout);
        if (!result.ok) throw new RequestError(`The pattern was not played.\n${result.error}`);

        const replaced = save && state.getSaved(pattern.id) !== undefined;
        if (save) state.savePattern(pattern);
        const saved = save ? ` ${replaced ? 'Replaced the saved pattern' : 'Saved as'} "${pattern.id}".` : ' It is not saved.';
        return [
          show(() => {
            state.playSource({ kind: 'custom', pattern, params: {} }, true);
            return `Now playing "${name}".${saved}`;
          }),
          ...result.warnings.map((w) => `Warning: ${w}`),
          `Preview at t=${result.snapshot.time.toFixed(1)}s (get_snapshot shows other times):`,
          result.snapshot.ascii,
        ].join('\n');
      }),
  );

  server.registerTool(
    'delete_pattern',
    {
      title: 'Delete pattern',
      description: 'Permanently deletes a saved custom pattern. Built-in patterns cannot be deleted.',
      inputSchema: { id: z.string().describe('Id of the saved pattern') },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id }) =>
      run(() => {
        state.deletePattern(id);
        return `Deleted "${id}".`;
      }),
  );

  server.registerTool(
    'set_panels',
    {
      title: 'Set panels',
      description:
        'Shows fixed colours on individual panels; all others are off. Get the panel ids and positions from get_layout. For gradients and anything that moves use create_pattern.',
      inputSchema: {
        panels: z.array(panelColorSchema).max(LIMITS.maxColorsPerFrame),
        keep: z.boolean().default(false).describe('Change only these panels of the current static drawing instead of starting with a dark wall'),
      },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ panels, keep }) =>
      run(() => {
        const { source, layout } = state.nowPlaying;
        const [checked] = checkColors([panels], layout, (_, i) => `panels[${i}]`);
        const before = keep && source.kind === 'panels' ? source.panels : [];
        const merged = mergeColors([...before, ...checked]);
        return show(() => {
          state.playSource({ kind: 'panels', panels: merged }, true);
          return `The drawing has ${merged.length} colour(s).`;
        });
      }),
  );

  server.registerTool(
    'show_frames',
    {
      title: 'Show frames',
      description:
        'Plays an explicit sequence of frames, each a list of panels with their colours (all others are off). For a few frames only: use create_pattern for anything longer or smoother.',
      inputSchema: {
        frames: z
          .array(z.array(panelColorSchema).max(LIMITS.maxColorsPerFrame))
          .min(1)
          .max(LIMITS.maxFrames)
          .describe(`Up to ${LIMITS.maxFrames} frames with at most ${LIMITS.maxTotalColors} colours in total`),
        fps: z.number().min(LIMITS.minFps).max(LIMITS.maxFps).default(4).describe('Frames per second'),
        loop: z.boolean().default(true).describe('Repeat; otherwise stay on the last frame'),
        name: nameSchema.optional().describe('Display name'),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ frames, fps, loop, name }) =>
      run(() => {
        const checked = checkColors(frames, state.nowPlaying.layout, (f, i) => `frames[${f}][${i}]`);
        return show(() => {
          state.playSource({ kind: 'frames', frames: checked, fps, loop, ...(name && { name }) }, true);
          return `Now showing ${frames.length} frame(s) at ${fps} fps.`;
        });
      }),
  );

  server.registerTool(
    'clear',
    {
      title: 'Clear',
      description: 'Turns all panels off. The layout stays.',
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () =>
      run(() =>
        show(() => {
          state.clear();
          return 'The wall is dark.';
        }),
      ),
  );

  // --- Layout ------------------------------------------------------------------------------------

  /** Message after a change of the layout. */
  const layoutChanged = (saved: boolean, shuffled: boolean): string =>
    withNotes(
      `The layout is now ${describeLayout(state.nowPlaying.layout)}.${saved ? ' Saved.' : ''} The wall shows: ${describeSource(state.nowPlaying)}.`,
      [shuffled && !state.nowPlaying.options.shuffle && SHUFFLE_ENDED, ...visibilityNotes()],
    );
  const saveAsSchema = nameSchema.optional().describe('Also save the resulting layout permanently under this name; the same name replaces an earlier one');

  server.registerTool(
    'list_layouts',
    {
      title: 'List layouts',
      description: 'Lists the layout presets with their params, and the saved layouts.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => JSON.stringify({ current: state.nowPlaying.layout.id, layouts: state.layouts })),
  );

  server.registerTool(
    'get_layout',
    {
      title: 'Get layout',
      description:
        'Describes the panels on the wall: id, shape, centre in mm (x right, y up), rotation, neighbours, and free ports with the direction they face (0° right, 90° up).',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => `${describeLayout(state.nowPlaying.layout)}\n${listPanels(state.nowPlaying.layout)}`),
  );

  server.registerTool(
    'set_layout',
    {
      title: 'Set layout',
      description:
        'Replaces all panels on the wall: with a preset or saved layout (`id`, see list_layouts), or with your own list of `panels`. ' +
        'In that list, place the first panel anywhere and attach each further one to an earlier one with attachTo and port, or give x, y and rotation. ' +
        'What is playing goes on, on the new panels. On an error nothing changes.',
      inputSchema: {
        id: z.string().optional().describe('Id of a preset or saved layout'),
        params: paramsSchema.optional().describe('Params of the preset, e.g. {"columns": 8}'),
        panels: z.array(newPanelSchema).min(1).max(LAYOUT_LIMITS.maxPanels).optional(),
        name: nameSchema.optional().describe('Display name for your own panels'),
        save_as: saveAsSchema,
      },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id, params, panels, name, save_as }) =>
      run(() => {
        if ((id === undefined) === (panels === undefined)) throw new RequestError('Give either id or panels');
        if (panels && params) throw new RequestError('params are for presets only');
        const { shuffle } = state.nowPlaying.options;
        if (panels) state.setPanels(addPanels([], panels), name ?? save_as ?? 'Custom layout', true);
        else state.useLayout(id!, params, true);
        if (save_as) state.saveLayout(save_as);
        return layoutChanged(save_as !== undefined, shuffle);
      }),
  );

  server.registerTool(
    'edit_layout',
    {
      title: 'Edit layout',
      description:
        'Changes the panels on the wall: removes, moves and adds some, in this order. All changes are made or, on an error, none. See get_layout for ids and free ports. With save_as alone it saves the layout as it is.',
      inputSchema: {
        remove: z.array(idSchema).optional().describe('Ids of panels to remove'),
        move: z
          .array(movedPanelSchema)
          .optional()
          .describe('Panels to move or turn: new x, y or rotation (what is not given stays), or attachTo and port'),
        add: z.array(newPanelSchema).optional().describe('New panels, placed as in set_layout'),
        save_as: saveAsSchema,
      },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ remove = [], move = [], add = [], save_as }) =>
      run(() => {
        let { panels } = state.nowPlaying.layout;
        const { shuffle } = state.nowPlaying.options;
        const find = (id: string) => {
          const panel = panels.find((p) => p.id === id);
          if (!panel) throw new RequestError(`There is no panel "${id}", see get_layout`);
          return panel;
        };
        if (!remove.length && !move.length && !add.length && !save_as) throw new RequestError('Give at least one of remove, move, add and save_as');
        for (const id of remove) {
          const gone = find(id);
          panels = panels.filter((p) => p !== gone);
        }
        for (const { id, ...place } of move) {
          const old = find(id);
          const moved = placePanel(id, old.shape, place, panels.filter((p) => p !== old), old);
          panels = panels.map((p) => (p === old ? moved : p));
        }
        panels = addPanels(panels, add);
        if (remove.length || move.length || add.length) state.setPanels(panels, undefined, true);
        if (save_as) state.saveLayout(save_as);
        return layoutChanged(save_as !== undefined, shuffle);
      }),
  );

  server.registerTool(
    'delete_layout',
    {
      title: 'Delete layout',
      description: 'Permanently deletes a saved layout. If it is in use, its panels stay on the wall. Presets cannot be deleted.',
      inputSchema: { id: z.string().describe('Id of the saved layout') },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id }) =>
      run(() => {
        state.deleteLayout(id);
        return `Deleted "${id}".`;
      }),
  );

  // --- Checking ----------------------------------------------------------------------------------

  server.registerTool(
    'get_snapshot',
    {
      title: 'Get snapshot',
      description:
        'Reports what is playing, the options, the layout, and one frame as text, so that you can check your work. The frame is simulated on the server and can differ slightly from the viewer.',
      inputSchema: {
        time: z
          .number()
          .min(0)
          .max(MAX_SNAPSHOT_TIME)
          .optional()
          .describe(`Pattern time in seconds since the start (0-${MAX_SNAPSHOT_TIME}). Default: now`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ time }) =>
      run(() => {
        const { nowPlaying, viewerError } = state;
        const code = nowPlaying.source.kind === 'custom' ? nowPlaying.source.pattern.code : undefined;
        const next = state.shuffleInMs;
        const lines = [
          `Playing: ${describeSource(nowPlaying)}`,
          `Layout: ${describeLayout(nowPlaying.layout)}`,
          `Options: ${JSON.stringify(nowPlaying.options)}`,
          ...(next === null
            ? []
            : [`Shuffle: next ${SHUFFLED[nowPlaying.options.shuffleWhat]} in ${Math.ceil(next / 1000)}s${nowPlaying.options.speed === 0 ? ' of playing (paused)' : ''}`]),
          `Viewers connected: ${viewerCount()}`,
        ];
        if (viewerError) lines.push(`The viewer reported: ${describeError(viewerError, code)}`);
        const wanted = time ?? state.patternTime;
        try {
          const shot = takeSnapshot(nowPlaying, wanted);
          const early =
            shot.stoppedBy === 'cap'
              ? ` (not ${wanted.toFixed(1)}s: snapshots go up to ${MAX_SNAPSHOT_TIME}s)`
              : shot.stoppedBy === 'budget'
                ? ` (not ${wanted.toFixed(1)}s: the pattern takes too long to compute to get further from the start)`
                : '';
          lines.push(`Frame at t=${shot.time.toFixed(2)}s${early}, shown at full brightness:`, shot.ascii);
        } catch (e) {
          throw new RequestError([...lines, `No frame: ${describeError(e, code)}`].join('\n'));
        }
        return lines.join('\n');
      }),
  );

  server.registerTool(
    'get_viewer_url',
    {
      title: 'Get viewer URL',
      description: 'Returns the address of the viewer for the user to open in a browser.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => `${viewerUrl()}\nViewers connected: ${viewerCount()}`),
  );

  return server;
}
