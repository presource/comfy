// =============================================================================
// Unit tests — seed-control.ts ("Control After Generate" semantics)
// =============================================================================
//
// Every assertion below is an exact value, not a range: the seed arithmetic is
// integer math over an injectable `RandomSource`, so the random source is
// always injected (a C(l)SPRNG would make the expectation unreproducible).
// Workflows are parsed with parseWorkflowJson so the seed↔control pairing runs
// against the same UINode shape the dashboard and the prompt serializer use
// (workflow-parser.ts:326-387).
//
// `applySeedControls` also CONSUMES a randomize mode: the same pass that rolls
// the seed rewrites the control slot to `keep` so the returned document is a
// fixed point (the LOCK RULE in the module header). That is why every
// randomize expectation below asserts `pinnedControlIndex` and the post-run
// widget array, not just the generated number.
//
// Cross-references into the module under test:
//   • LOCK RULE (randomize → keep) ........ seed-control.ts:45-58
//   • vocabulary + aliases ............... seed-control.ts:72-116
//   • randomSeedInteger + bound clamps ... seed-control.ts:199-215
//   • seed↔control pairing ............... seed-control.ts:217-354
//   • nextSeedValue arithmetic ........... seed-control.ts:356-391
//   • applySeedControls purity + lock .... seed-control.ts:393-523
// =============================================================================

import { describe, expect, it } from 'vitest';
import {
    SEED_CONTROL_MODES,
    SEED_CONTROL_VALUES,
    applySeedControls,
    isSeedControlValue,
    nextSeedValue,
    parseSeedControlMode,
    randomSeedInteger,
    resolveSeedControls,
} from './seed-control';
import type { UINode } from './ui-node';
import { parseWorkflowJson } from './workflow-parser';

// ── Fixture helpers ─────────────────────────────────────────────────────────

// Canonical ComfyUI node fields; repeated in every fixture through the spread
// so each test only spells out the properties it actually cares about.
const NODE_DEFAULTS = {
    pos: [0, 0],
    size: [200, 100],
    flags: {},
    order: 0,
    mode: 0,
    properties: {},
} as const;

// Parse one node out of a v0.4 workflow. `nodes` + tuple `links` is the shape
// parseWorkflowJson auto-detects as workflow-v04 (workflow-parser.ts:449-477);
// an empty tuple array keeps the link map empty.
function parseNode(node: Record<string, unknown>): UINode {
    const [parsed] = parseWorkflowJson({
        version: 0.4,
        nodes: [{ ...NODE_DEFAULTS, ...node }],
        links: [],
    });
    return parsed;
}

// Parse a whole v0.4 workflow body (no links) into a node tree.
function parseTree(nodes: Record<string, unknown>[]): UINode[] {
    return parseWorkflowJson({
        version: 0.4,
        nodes: nodes.map((node) => ({ ...NODE_DEFAULTS, ...node })),
        links: [],
    });
}

// A v1 subgraph wrapper (UUID type) whose definition holds one KSampler.
// parseWorkflowJson expands the definition into `subgraphNodes`
// (workflow-parser.ts:122-234), which is what applySeedControls recurses into.
const SUBGRAPH_ID = '11111111-2222-3333-4444-555555555555';

function parseSubgraphTree(): UINode[] {
    return parseWorkflowJson({
        version: 1,
        nodes: [{ ...NODE_DEFAULTS, id: 1, type: SUBGRAPH_ID }],
        links: [],
        definitions: {
            subgraphs: [
                {
                    id: SUBGRAPH_ID,
                    name: 'Bench Subgraph',
                    inputs: [],
                    outputs: [],
                    links: [],
                    nodes: [
                        {
                            ...NODE_DEFAULTS,
                            id: 9,
                            type: 'KSampler',
                            widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
                        },
                    ],
                },
            ],
        },
    });
}

// ── Mode vocabulary ────────────────────────────────────────────────────────

describe('seed control vocabulary', () => {
    // ComfyUI exports `fixed`, this registry lists `keep`; both mean the no-op
    // (seed-control.ts:80-88). Anything unrecognized must also stay a no-op so
    // a future ComfyUI mode can never advance a seed by accident.
    it('normalizes stored strings into the four behaviors', () => {
        expect(['randomize', 'increment', 'decrement'].map(parseSeedControlMode)).toEqual([
            'randomize',
            'increment',
            'decrement',
        ]);
        expect(parseSeedControlMode('fixed')).toBe('keep');
        expect(parseSeedControlMode('keep')).toBe('keep');
        expect(
            ['Randomize', 'FIXED', 'randomise', '', undefined, null, 0, 42, true].map(parseSeedControlMode),
        ).toEqual(['keep', 'keep', 'keep', 'keep', 'keep', 'keep', 'keep', 'keep', 'keep']);
    });

    // The guard is what lets resolveControlIndex() decide positionally whether
    // the neighbour slot really is a control slot (seed-control.ts:93-101), so
    // it must accept exactly the five stored strings and nothing else.
    it('guards exactly the five registered control strings', () => {
        expect(SEED_CONTROL_VALUES).toEqual(['fixed', 'keep', 'randomize', 'increment', 'decrement']);
        expect(SEED_CONTROL_VALUES.map(isSeedControlValue)).toEqual([true, true, true, true, true]);
        expect(['Randomize', 'FIXED', 'randomise', '', undefined, null, 0, 42, true].map(isSeedControlValue)).toEqual([
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
        ]);
        expect(SEED_CONTROL_MODES).toEqual(['keep', 'randomize', 'increment', 'decrement']);
    });
});

// ── randomSeedInteger ──────────────────────────────────────────────────────

describe('randomSeedInteger', () => {
    // span = max - min + 1 (inclusive bounds); result = min + floor(unit * span).
    it('maps a zero unit onto the lower bound', () => {
        expect(randomSeedInteger({ min: 5, max: 9, random: () => 0 })).toBe(5);
    });

    it('maps a half unit into the middle of the inclusive span', () => {
        expect(randomSeedInteger({ min: 0, max: 99, random: () => 0.5 })).toBe(50);
    });

    it('reaches the inclusive upper bound for the largest unit below one', () => {
        // 0.9999999999999999 = 1 - 2^-53; 0.9999999999999999 * 10 = 9.999...998 → floor 9.
        expect(randomSeedInteger({ min: 0, max: 9, random: () => 0.9999999999999999 })).toBe(9);
    });

    // The unit is clamped into [0, 1-ε] before multiplying so a runaway source
    // can never yield hi + 1 (seed-control.ts:212-214).
    it('clamps a unit of exactly one', () => {
        expect(randomSeedInteger({ min: 0, max: 9, random: () => 1 })).toBe(9);
    });

    // Defaults are min 0 / max 2^53-1, i.e. an inclusive span of 2^53.
    // floor(0.5 * (Number.MAX_SAFE_INTEGER + 1)) = floor(2^52) = 4503599627370496.
    it('defaults to the full safe-integer window', () => {
        expect(randomSeedInteger({ random: () => 0.5 })).toBe(4503599627370496);
    });

    // 0xffffffffffffffff (1.8e19, ComfyUI's own seed maximum) exceeds the
    // exactly-representable range (seed-control.ts:171-179), so it collapses
    // onto Number.MAX_SAFE_INTEGER and matches the default window exactly.
    it('collapses a max above the safe-integer window onto Number.MAX_SAFE_INTEGER', () => {
        expect(0xffffffffffffffff).toBe(18446744073709551616);
        expect(randomSeedInteger({ max: 0xffffffffffffffff, random: () => 0.5 })).toBe(4503599627370496);
        // With the unit clamped to 1 - 2^-52 the top of the 2^53 span is
        // (1 - 2^-52) * 2^53 = 2^53 - 2 = 9007199254740990.
        expect(randomSeedInteger({ max: 0xffffffffffffffff, random: () => 0.9999999999999999 })).toBe(
            9007199254740990,
        );
    });

    // hi is lifted onto lo (Math.max in seed-control.ts:210), so an inverted
    // pair degenerates to the single-value range [min, min].
    it('lifts an inverted upper bound onto the lower bound', () => {
        expect(randomSeedInteger({ min: 10, max: 2, random: () => 0.5 })).toBe(10);
    });

    // A non-finite unit is treated as 0 (seed-control.ts:213) — lower bound.
    it('returns the lower bound for a non-finite unit', () => {
        expect(randomSeedInteger({ min: 0, max: 9, random: () => NaN })).toBe(0);
        expect(randomSeedInteger({ min: 5, max: 9, random: () => Number.POSITIVE_INFINITY })).toBe(5);
    });

    // Secondary guard behind the exact values above: a seed slot must never
    // receive a fractional number.
    it('always produces an integer', () => {
        expect(
            [
                randomSeedInteger({ min: 5, max: 9, random: () => 0 }),
                randomSeedInteger({ min: 0, max: 99, random: () => 0.5 }),
                randomSeedInteger({ random: () => 0.5 }),
            ].map(Number.isInteger),
        ).toEqual([true, true, true]);
    });

    it('does not mutate the options object', () => {
        const random = () => 0.5;
        const options = { min: 0, max: 99, random };
        expect(randomSeedInteger(options)).toBe(50);
        expect(options.min).toBe(0);
        expect(options.max).toBe(99);
        expect(options.random).toBe(random);
    });
});

// ── nextSeedValue ──────────────────────────────────────────────────────────

describe('nextSeedValue', () => {
    // increment/decrement add or subtract `step` and clamp (seed-control.ts:384-387).
    it('increments by the declared step', () => {
        expect(nextSeedValue(41, { mode: 'increment', min: 0, max: 100, step: 1 })).toBe(42);
        expect(nextSeedValue(41, { mode: 'increment', min: 0, max: 100, step: 3 })).toBe(44);
    });

    // Workflows written by other tools may store the seed as a numeric string;
    // toSeedNumber() rounds it to the same integer (seed-control.ts:185-197).
    it('coerces a numeric string seed before advancing', () => {
        expect(nextSeedValue('41', { mode: 'increment', min: 0, max: 100, step: 1 })).toBe(42);
    });

    it('clamps an increment at the upper bound', () => {
        expect(nextSeedValue(100, { mode: 'increment', min: 0, max: 100, step: 1 })).toBe(100);
    });

    it('decrements and clamps at the lower bound', () => {
        expect(nextSeedValue(5, { mode: 'decrement', min: 0, max: 100, step: 1 })).toBe(4);
        expect(nextSeedValue(0, { mode: 'decrement', min: 0, max: 100, step: 1 })).toBe(0);
    });

    // keep is the no-op but still integer-coerces, so calling it is harmless
    // (seed-control.ts:380-390).
    it('returns the integer-coerced current value for keep', () => {
        expect(nextSeedValue(7.4, { mode: 'keep', min: 0, max: 100, step: 1 })).toBe(7);
    });

    // randomize delegates to randomSeedInteger over the target window:
    // span = 101, floor(0.5 * 101) = 50.
    it('randomizes over the target window through the injected source', () => {
        expect(nextSeedValue(41, { mode: 'randomize', min: 0, max: 100, step: 1 }, () => 0.5)).toBe(50);
    });

    it('does not mutate the target descriptor', () => {
        const target = { mode: 'increment', min: 0, max: 100, step: 1 } as const;
        expect(nextSeedValue(41, target)).toBe(42);
        expect(target).toEqual({ mode: 'increment', min: 0, max: 100, step: 1 });
    });
});

// ── resolveSeedControls ────────────────────────────────────────────────────

describe('resolveSeedControls', () => {
    // The registry's `linkedTo: 'control_after_generate'` declaration is the
    // only "this node has a seed" fact (seed-control.ts:303-318). Both KSampler
    // widgets land at widgets_values 0/1, and 0xffffffffffffffff max collapses
    // onto Number.MAX_SAFE_INTEGER.
    it('pairs a KSampler seed with its registered control slot', () => {
        const node = parseNode({
            id: 3,
            type: 'KSampler',
            widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
        });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // ComfyUI-exported workflows store `fixed`; it resolves to the keep no-op
    // but keeps controlIndex pointing at the slot it came from.
    it('treats ComfyUI fixed as the keep no-op', () => {
        const node = parseNode({
            id: 3,
            type: 'KSampler',
            widgets_values: [0, 'fixed', 20, 8, 'euler', 'normal', 1],
        });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'keep',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // A node whose widgets_values omits the control slot falls back to the
    // registry default, which is KSampler's own "randomize" (KSampler.ts:30).
    it('falls back to the registry default when the control slot is missing', () => {
        const node = parseNode({ id: 3, type: 'KSampler', widgets_values: [5] });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // No widget at the seed slot means nothing would be submitted.
    it('returns no targets when the seed slot itself is absent', () => {
        expect(resolveSeedControls(parseNode({ id: 3, type: 'KSampler', widgets_values: [] }))).toEqual([]);
    });

    it('pairs KSamplerAdvanced noise_seed through its companion slot', () => {
        const node = parseNode({
            id: 7,
            type: 'KSamplerAdvanced',
            widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1, 0, 10000, 'disable'],
        });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'noise_seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // rgthree's Seed node declares a symmetric ±2^50 range (Seedrgthree.ts:18-19).
    it('pairs the rgthree Seed node with its declared symmetric range', () => {
        const node = parseNode({ id: 12, type: 'Seed (rgthree)', widgets_values: [42, 'increment'] });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'increment',
                min: -1125899906842624,
                max: 1125899906842624,
                step: 1,
            },
        ]);
    });

    // RandomNoise registers `noise_seed` + linkedTo but deliberately omits the
    // companion (RandomNoise.ts:12-24), so slot 1 is adopted positionally —
    // only because it actually holds a control string (seed-control.ts:254-279).
    it('adopts the following slot positionally for RandomNoise', () => {
        const node = parseNode({ id: 4, type: 'RandomNoise', widgets_values: [0, 'randomize'] });

        expect(resolveSeedControls(node)).toEqual([
            {
                valueIndex: 0,
                valueName: 'noise_seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    it('leaves a RandomNoise without a control string unpaired', () => {
        expect(resolveSeedControls(parseNode({ id: 4, type: 'RandomNoise', widgets_values: [0] }))).toEqual([
            {
                valueIndex: 0,
                valueName: 'noise_seed',
                controlIndex: null,
                mode: 'keep',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
        // A non-control neighbour (steps-like number) is never adopted.
        expect(resolveSeedControls(parseNode({ id: 4, type: 'RandomNoise', widgets_values: [0, 20] }))).toEqual([
            {
                valueIndex: 0,
                valueName: 'noise_seed',
                controlIndex: null,
                mode: 'keep',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // A seed promoted to an input and wired to a REAL producer is overridden by
    // the link in the API prompt (workflow-prompt.ts:186-190), so advancing the
    // widget would only churn the workflow (seed-control.ts:276-285).
    it('skips a seed fed by a real producer node', () => {
        const nodes = parseWorkflowJson({
            version: 0.4,
            nodes: [
                { ...NODE_DEFAULTS, id: 100, type: 'PrimitiveNode', widgets_values: [7] },
                {
                    ...NODE_DEFAULTS,
                    id: 3,
                    type: 'KSampler',
                    inputs: [{ name: 'seed', type: 'INT', link: 2, widget: { name: 'seed' } }],
                    widgets_values: [7, 'randomize', 20, 8, 'euler', 'normal', 1],
                },
            ],
            links: [[2, '100', 0, '3', 0, 'INT']],
        });

        // Fixture sanity: the parser resolved the wire to the real node.
        expect(nodes[0].classType).toBe('PrimitiveNode');
        expect(nodes[1].connections).toEqual([
            { name: 'seed', type: 'INT', sourceNodeId: '100', sourceSlot: 0, linkId: 2 },
        ]);
        expect(resolveSeedControls(nodes[1])).toEqual([]);
    });

    // The subgraph sentinel -10 is dropped during flattening, so the widget
    // value IS what gets submitted — the exact reported bug shape
    // (seed-control.ts:281-301).
    it('keeps advancing a seed wired to the subgraph sentinel', () => {
        const nodes = parseWorkflowJson({
            version: 0.4,
            nodes: [
                {
                    ...NODE_DEFAULTS,
                    id: 5,
                    type: 'KSampler',
                    inputs: [{ name: 'seed', type: 'INT', link: 3, widget: { name: 'seed' } }],
                    widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
                },
            ],
            links: [[3, '-10', 4, '5', 0, 'INT']],
        });

        expect(nodes[0].connections).toEqual([
            { name: 'seed', type: 'INT', sourceNodeId: '-10', sourceSlot: 4, linkId: 3 },
        ]);
        expect(resolveSeedControls(nodes[0])).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);
    });

    // Disabled (2) and bypassed (4) nodes never reach the API prompt, so their
    // seeds must not churn (seed-control.ts:309-320).
    it('skips disabled and bypassed nodes', () => {
        expect(
            resolveSeedControls(
                parseNode({
                    id: 3,
                    type: 'KSampler',
                    mode: 2,
                    widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
                }),
            ),
        ).toEqual([]);
        expect(
            resolveSeedControls(
                parseNode({
                    id: 3,
                    type: 'KSampler',
                    mode: 4,
                    widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
                }),
            ),
        ).toEqual([]);
    });

    // Unregistered class types carry no layout, hence no linkedTo declaration.
    it('skips unregistered node types', () => {
        expect(
            resolveSeedControls(parseNode({ id: 3, type: 'TotallyUnknownNode', widgets_values: [0, 'randomize'] })),
        ).toEqual([]);
    });

    it('does not mutate the node it resolves', () => {
        const node = parseNode({
            id: 3,
            type: 'KSampler',
            widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
        });
        const snapshot = JSON.parse(JSON.stringify(node)) as UINode;

        resolveSeedControls(node);

        expect(node).toEqual(snapshot);
        expect(node.widgets[0]).toEqual({ value: 0, index: 0 });
        expect(node.widgets[1]).toEqual({ value: 'randomize', index: 1 });
    });
});

// ── applySeedControls ──────────────────────────────────────────────────────

describe('applySeedControls', () => {
    // The change entry records exactly what the next serialization submits, and
    // the returned tree carries that same number (seed-control.ts:395-418).
    it('advances seeds and reports the exact changes', () => {
        const tree = parseTree([
            {
                id: 1,
                type: 'KSampler',
                widgets_values: [10, 'increment', 20, 8, 'euler', 'normal', 1],
            },
            {
                id: 4,
                type: 'KSampler',
                widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1],
            },
        ]);
        // Deep snapshot of the input tree to prove purity afterwards.
        const before = JSON.parse(JSON.stringify(tree)) as UINode[];

        const result = applySeedControls(tree, { random: () => 0.5 });

        expect(result.changes).toEqual([
            // increment never pins: the control string is left for the next run.
            {
                nodeId: '1',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'increment',
                from: 10,
                to: 11,
                pinnedControlIndex: null,
            },
            // randomize over [0, 2^53-1]: span = 2^53, floor(0.5 * 2^53) = 2^52.
            // The control slot (widgets_values index 1) is consumed to `keep` in
            // the same pass (LOCK RULE), hence pinnedControlIndex 1.
            {
                nodeId: '4',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 0,
                to: 4503599627370496,
                pinnedControlIndex: 1,
            },
        ]);
        // Only the seed slot changed; every other widget value is untouched.
        expect(result.nodes[0].widgets).toEqual([
            { value: 11, index: 0 },
            { value: 'increment', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // The randomize node's control slot now reads `keep`, matching the
        // submitted document the caller serializes after committing this tree.
        expect(result.nodes[1].widgets).toEqual([
            { value: 4503599627370496, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // Input tree is not mutated by any means.
        expect(tree).toEqual(before);
        expect(tree[0].widgets[0]).toEqual({ value: 10, index: 0 });
        expect(tree[1].widgets[0]).toEqual({ value: 0, index: 0 });
        expect(tree[1].widgets[1]).toEqual({ value: 'randomize', index: 1 });
    });

    // A pass with nothing to do must return the very same objects so a
    // setState(tree) with zero changes causes no re-render churn
    // (seed-control.ts:435-444).
    it('preserves node and widget identity when every mode is keep', () => {
        const tree = parseTree([
            {
                id: 1,
                type: 'KSampler',
                widgets_values: [10, 'keep', 20, 8, 'euler', 'normal', 1],
            },
            // RandomNoise without a control slot resolves to the keep no-op too.
            { id: 2, type: 'RandomNoise', widgets_values: [7] },
        ]);

        const result = applySeedControls(tree, { random: () => 0.5 });

        expect(result.changes).toEqual([]);
        expect(result.nodes[0]).toBe(tree[0]);
        expect(result.nodes[0].widgets).toBe(tree[0].widgets);
        expect(result.nodes[1]).toBe(tree[1]);
        expect(result.nodes[1].widgets).toBe(tree[1].widgets);
        expect(result.nodes[0].widgets[0]).toEqual({ value: 10, index: 0 });
        expect(result.nodes[1].widgets[0]).toEqual({ value: 7, index: 0 });
    });

    // Clamping (seed-control.ts:181-183) means an increment at the upper bound
    // and a decrement at the lower bound both produce from === to, which is
    // intentionally NOT reported as a change (seed-control.ts:494-498).
    it('reports no change for an increment or decrement already at a bound', () => {
        const tree = parseTree([
            {
                id: 1,
                type: 'KSampler',
                widgets_values: [Number.MAX_SAFE_INTEGER, 'increment', 20, 8, 'euler', 'normal', 1],
            },
            {
                id: 2,
                type: 'KSampler',
                widgets_values: [0, 'decrement', 20, 8, 'euler', 'normal', 1],
            },
            {
                id: 3,
                type: 'KSampler',
                widgets_values: [41, 'increment', 20, 8, 'euler', 'normal', 1],
            },
        ]);

        // No random source injected: neither randomize path is taken, so the
        // CSPRNG is never consulted and the run stays deterministic.
        const result = applySeedControls(tree);

        expect(tree[0].widgets[0]).toEqual({ value: Number.MAX_SAFE_INTEGER, index: 0 });
        expect(result.changes).toEqual([
            {
                nodeId: '3',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'increment',
                from: 41,
                to: 42,
                pinnedControlIndex: null,
            },
        ]);
        // A clamped no-op produces no change entry at all, so the two bound
        // nodes keep identity — and, because increment/decrement are never
        // pinned, their control strings are preserved verbatim.
        expect(result.nodes[0]).toBe(tree[0]);
        expect(result.nodes[1]).toBe(tree[1]);
        expect(result.nodes[0].widgets).toEqual([
            { value: Number.MAX_SAFE_INTEGER, index: 0 },
            { value: 'increment', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        expect(result.nodes[1].widgets).toEqual([
            { value: 0, index: 0 },
            { value: 'decrement', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        expect(result.nodes[2]).not.toBe(tree[2]);
        expect(result.nodes[2].widgets).toEqual([
            { value: 42, index: 0 },
            { value: 'increment', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
    });

    // Structural sharing: only the changed node, its widgets array and its
    // seed widget object are new; siblings keep identity (seed-control.ts:435-444).
    it('shares structure with every untouched node', () => {
        const tree = parseTree([
            { id: 1, type: 'KSampler', widgets_values: [10, 'increment', 20, 8, 'euler', 'normal', 1] },
            { id: 2, type: 'KSampler', widgets_values: [0, 'keep', 20, 8, 'euler', 'normal', 1] },
            { id: 3, type: 'PreviewImage', widgets_values: [] },
            { id: 4, type: 'KSampler', widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1] },
        ]);

        const result = applySeedControls(tree, { random: () => 0.5 });

        expect(result.nodes.map((node) => node.id)).toEqual(['1', '2', '3', '4']);
        expect(result.nodes[0]).not.toBe(tree[0]);
        expect(result.nodes[0].widgets).not.toBe(tree[0].widgets);
        expect(result.nodes[0].widgets[0]).not.toBe(tree[0].widgets[0]);
        expect(result.nodes[1]).toBe(tree[1]);
        expect(result.nodes[1].widgets).toBe(tree[1].widgets);
        expect(result.nodes[2]).toBe(tree[2]);
        expect(result.nodes[2].widgets).toBe(tree[2].widgets);
        expect(result.nodes[3]).not.toBe(tree[3]);
        expect(result.nodes[3].widgets[0]).toEqual({ value: 4503599627370496, index: 0 });
        // Sibling widgets keep identity even inside a replaced node.
        expect(result.nodes[0].widgets[1]).toBe(tree[0].widgets[1]);
        // The randomize node's control widget, however, IS replaced by the
        // `keep` pin — the increment node's control widget keeps identity
        // because increment is never pinned (LOCK RULE).
        expect(result.nodes[3].widgets[1]).not.toBe(tree[3].widgets[1]);
        expect(result.nodes[3].widgets[1]).toEqual({ value: 'keep', index: 1 });
    });

    // A different injected unit pins a different exact integer: span = 2^53,
    // floor(0.25 * 2^53) = 2^51 = 2251799813685248. The mode is still consumed
    // to `keep`, so the change reports the pinned control slot too.
    it('is fully deterministic for randomize with an injected source', () => {
        const tree = parseTree([
            { id: 1, type: 'KSampler', widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1] },
        ]);

        const result = applySeedControls(tree, { random: () => 0.25 });

        expect(result.changes).toEqual([
            {
                nodeId: '1',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 0,
                to: 2251799813685248,
                pinnedControlIndex: 1,
            },
        ]);
        expect(result.nodes[0].widgets).toEqual([
            { value: 2251799813685248, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
    });

    // Wrapper nodes hold no executable class_type, but their internals are
    // flattened into the prompt, so their seeds must advance too
    // (seed-control.ts:443-445). The wrapper is replaced because its child
    // changed; its other fields are carried over unchanged. The randomize lock
    // applies to the INTERNAL node's control slot (index 1 of the inner
    // KSampler), which is what flattenSubgraphNodes puts into the prompt.
    it('recurses into subgraph nodes and preserves the wrapper fields', () => {
        const tree = parseSubgraphTree();
        expect(tree[0].classType).toBe('Bench Subgraph');
        expect(tree[0].subgraphNodes![0].classType).toBe('KSampler');

        const result = applySeedControls(tree, { random: () => 0.5 });

        // The change records the INTERNAL node id, not the wrapper's.
        expect(result.changes).toEqual([
            {
                nodeId: '9',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 0,
                to: 4503599627370496,
                pinnedControlIndex: 1,
            },
        ]);
        expect(result.nodes[0]).not.toBe(tree[0]);
        expect(result.nodes[0].subgraphNodes![0]).not.toBe(tree[0].subgraphNodes![0]);
        expect(result.nodes[0].subgraphNodes![0].widgets).toEqual([
            { value: 4503599627370496, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // Wrapper fields carried over unchanged (only subgraphNodes is new).
        expect(result.nodes[0].id).toBe('1');
        expect(result.nodes[0].classType).toBe('Bench Subgraph');
        expect(result.nodes[0].mode).toBe(0);
        expect(result.nodes[0].order).toBe(0);
        expect(result.nodes[0].position).toEqual([0, 0]);
        expect(result.nodes[0].size).toEqual([200, 100]);
        expect(result.nodes[0].widgets).toBe(tree[0].widgets);
        expect(result.nodes[0].subgraphDef).toBe(tree[0].subgraphDef);
        expect(result.nodes[0].subgraphLinks).toBe(tree[0].subgraphLinks);
        // The input tree's internal seed + control string are unchanged.
        expect(tree[0].subgraphNodes![0].widgets[0]).toEqual({ value: 0, index: 0 });
        expect(tree[0].subgraphNodes![0].widgets[1]).toEqual({ value: 'randomize', index: 1 });
    });

    // ── LOCK RULE — randomize is consumed into keep ─────────────────────

    // The core lock contract (seed-control.ts:45-58, 477-516): the pass that
    // generates a random seed rewrites the control slot to `keep`, and the
    // returned tree is a FIXED POINT — running the executor over it again is a
    // no-op, which is exactly what restoring a generation from its image needs.
    it('pins randomize to keep so the returned tree is a fixed point', () => {
        const tree = parseTree([
            { id: 7, type: 'KSampler', widgets_values: [7, 'randomize', 20, 8, 'euler', 'normal', 1] },
        ]);

        const result = applySeedControls(tree, { random: () => 0.5 });

        // Full entry: the pinned slot is widgets_values index 1 (KSampler's
        // registered control_after_generate companion).
        expect(result.changes).toEqual([
            {
                nodeId: '7',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 7,
                to: 4503599627370496,
                pinnedControlIndex: 1,
            },
        ]);
        // Full widget array: the seed is the generated number and the control
        // slot reads `keep` — that pair is what gets submitted.
        expect(result.nodes[0].widgets).toEqual([
            { value: 4503599627370496, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // The input tree still holds the pre-run pair (seed 7 + randomize), so
        // the pin happened on the copy only.
        expect(tree[0].widgets[0]).toEqual({ value: 7, index: 0 });
        expect(tree[0].widgets[1]).toEqual({ value: 'randomize', index: 1 });

        // Fixed point: a second pass over the committed tree finds nothing to
        // do, rolls no new seed (the source is never consulted) and returns the
        // very same objects.
        const replay = applySeedControls(result.nodes, { random: () => 1 });
        expect(replay.changes).toEqual([]);
        expect(replay.nodes[0]).toBe(result.nodes[0]);
        expect(replay.nodes[0].widgets).toBe(result.nodes[0].widgets);
    });

    // `keep` and ComfyUI's `fixed` ALREADY are the pinned state, so there is
    // nothing to consume: the mode resolves to the no-op, the target is
    // filtered out before the pin decision (seed-control.ts:467-468), and the
    // run reports no change entry at all (so no `pinnedControlIndex` field
    // exists to assert) and preserves identity. `fixed` is deliberately NOT
    // byte-rewritten to `keep` — round-trip stability for ComfyUI exports.
    it('leaves an already keep or fixed control slot byte-identical', () => {
        const tree = parseTree([
            { id: 1, type: 'KSampler', widgets_values: [7, 'keep', 20, 8, 'euler', 'normal', 1] },
            { id: 2, type: 'KSampler', widgets_values: [7, 'fixed', 20, 8, 'euler', 'normal', 1] },
        ]);

        const result = applySeedControls(tree, { random: () => 0.5 });

        expect(result.changes).toEqual([]);
        expect(result.nodes[0]).toBe(tree[0]);
        expect(result.nodes[1]).toBe(tree[1]);
        expect(result.nodes[0].widgets).toEqual([
            { value: 7, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // `fixed` survives verbatim — the alias is never normalized on disk.
        expect(result.nodes[1].widgets).toEqual([
            { value: 7, index: 0 },
            { value: 'fixed', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
    });

    // A KSampler whose widgets_values stops at the seed still resolves the
    // registry default `randomize` (KSampler.ts:30), but there is no control
    // widget to pin: the seed advances and `pinnedControlIndex` is null
    // (seed-control.ts:484-492). The mode therefore survives in the registry
    // default only — nothing in the document can be rewritten.
    it('advances a randomize seed with no control slot but pins nothing', () => {
        const tree = parseTree([{ id: 5, type: 'KSampler', widgets_values: [5] }]);

        // Fixture sanity: the mode comes from the layout default while the
        // control index is registered but has no widget behind it.
        expect(resolveSeedControls(tree[0])).toEqual([
            {
                valueIndex: 0,
                valueName: 'seed',
                controlIndex: 1,
                mode: 'randomize',
                min: 0,
                max: Number.MAX_SAFE_INTEGER,
                step: 1,
            },
        ]);

        const result = applySeedControls(tree, { random: () => 0.5 });

        expect(result.changes).toEqual([
            {
                nodeId: '5',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 5,
                to: 4503599627370496,
                pinnedControlIndex: null,
            },
        ]);
        // No slot was invented: the widget array still holds the seed alone.
        expect(result.nodes[0].widgets).toEqual([{ value: 4503599627370496, index: 0 }]);
    });

    // increment/decrement are intentionally NOT pinned (seed-control.ts:56-58):
    // they exist to walk the seed across runs, so the control string must stay
    // exactly as stored and no pin index is reported.
    it('never pins an increment or a decrement', () => {
        const tree = parseTree([
            { id: 1, type: 'KSampler', widgets_values: [10, 'increment', 20, 8, 'euler', 'normal', 1] },
            { id: 2, type: 'KSampler', widgets_values: [10, 'decrement', 20, 8, 'euler', 'normal', 1] },
        ]);

        // No random source: neither mode consults it, so the run is exact.
        const result = applySeedControls(tree);

        expect(result.changes).toEqual([
            {
                nodeId: '1',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'increment',
                from: 10,
                to: 11,
                pinnedControlIndex: null,
            },
            {
                nodeId: '2',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'decrement',
                from: 10,
                to: 9,
                pinnedControlIndex: null,
            },
        ]);
        expect(result.nodes[0].widgets).toEqual([
            { value: 11, index: 0 },
            { value: 'increment', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        expect(result.nodes[1].widgets).toEqual([
            { value: 9, index: 0 },
            { value: 'decrement', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
        // The untouched control widgets keep identity — no pin was written.
        expect(result.nodes[0].widgets[1]).toBe(tree[0].widgets[1]);
        expect(result.nodes[1].widgets[1]).toBe(tree[1].widgets[1]);
    });

    // The one deterministic `from === to` case for randomize: unit 0 over
    // [0, 2^53-1] yields 0, the seed already stored. The entry is still
    // reported because the MODE PIN is the real change (seed-control.ts:405-407,
    // 494-498) — a caller comparing from/to must not conclude "nothing ran".
    it('reports a randomize that coincidentally produced the stored seed', () => {
        const tree = parseTree([
            { id: 3, type: 'KSampler', widgets_values: [0, 'randomize', 20, 8, 'euler', 'normal', 1] },
        ]);

        const result = applySeedControls(tree, { random: () => 0 });

        expect(result.changes).toEqual([
            {
                nodeId: '3',
                widgetIndex: 0,
                widgetName: 'seed',
                mode: 'randomize',
                from: 0,
                to: 0,
                pinnedControlIndex: 1,
            },
        ]);
        expect(result.nodes[0].widgets).toEqual([
            { value: 0, index: 0 },
            { value: 'keep', index: 1 },
            { value: 20, index: 2 },
            { value: 8, index: 3 },
            { value: 'euler', index: 4 },
            { value: 'normal', index: 5 },
            { value: 1, index: 6 },
        ]);
    });
});
