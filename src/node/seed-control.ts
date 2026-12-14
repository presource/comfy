// =============================================================================
// Seed control — the "Control After Generate" contract for seed widgets
// =============================================================================
//
// WHY THIS FILE EXISTS
//
// `control_after_generate` is a FRONTEND-ONLY ComfyUI widget. The Python node
// declares no such input (see node-registry/KSampler.ts:14-32, which pairs
// `seed` with the companion through WidgetDef.linkedTo). Only the seed VALUE
// travels to POST /prompt; the control string just tells the CLIENT what to
// do with the widget around a queue. Nothing here was ever executed:
// `linkedTo` had no consumer anywhere and the dashboard merely round-tripped
// the string, so a workflow with "randomize" submitted the same seed on every
// run (the exact bug: KSampler showing seed 0 + randomize, never advancing).
//
// OWNERSHIP SPLIT (deliberate — this is the integration contract)
//
//   • THIS package owns the SEMANTICS. It is the package that declares what a
//     node DOES (node-registry/ holds each node's Python INPUT_TYPES), so the
//     mode vocabulary, the seed↔control pairing and the value arithmetic live
//     next to the node definitions — not in any consumer. Everything here is a
//     pure function over plain data, so it is usable from a browser, a server
//     or a script alike.
//
//   • The CALLER owns EXECUTION. A UI runs applySeedControls() over its editor
//     tree right before it builds the run document, commits the returned tree,
//     and serializes THAT tree — so the randomized / advanced number is both
//     what the pod receives and what the field shows afterwards. The dashboard
//     does this in
//     distribution/comfy-dashboard/src/frontend/features/workflow/components/
//     utils/useWorkflowEditor.ts (serializeRunRaw → usePods getCurrentRaw).
//     The server side never applies modes: a generation is submitted once, and
//     re-submitting a stored generation document must replay the same seeds.
//
// MODES (ComfyUI's vocabulary; `fixed` and this registry's `keep` are the same
// no-op — both accepted, see parseSeedControlMode):
//
//   randomize → a fresh uniform integer inside the widget's declared range
//   increment → current + step, clamped into the range
//   decrement → current - step, clamped into the range
//   keep/fixed → untouched (no change entry is produced, so callers can tell
//                "nothing happened" from "value happened to be identical")
//
// SEMANTICS DECISION — the produced value is BOTH submitted and left in the
// widget. LiteGraph's own frontend submits the widget's current value and only
// THEN advances the widget, so for one run the field displays a seed that was
// not used. Here "what the field shows is what was submitted" holds for every
// mode: the seed visible after a run is the seed of that run (copyable,
// auditable), and increment/decrement stay predictable without a queue.
// =============================================================================

import { comfyNodeRegistry } from './node-registry';
import type { NodeWidgetLayout, WidgetDef } from './node-registry/types';
import type { UINode, UIWidget } from './ui-node';

// ── Mode vocabulary ─────────────────────────────────────────────────────────

/** Resolved control mode — the normalized behavior, not the stored string. */
export type SeedControlMode = 'keep' | 'randomize' | 'increment' | 'decrement';

/** The four behaviors a caller may implement (everything but the no-op). */
export const SEED_CONTROL_MODES = ['keep', 'randomize', 'increment', 'decrement'] as const;

/**
 * Every raw string a workflow may carry in the control slot.
 *   - `keep`  — this registry's name for the no-op (KSampler.ts:24);
 *   - `fixed` — ComfyUI's own name for the same no-op — workflows exported
 *               from ComfyUI store `fixed`, so it MUST be accepted as an
 *               alias even though the combo lists `keep`;
 *   - the other three advance the value.
 */
export const SEED_CONTROL_VALUES = ['fixed', 'keep', 'randomize', 'increment', 'decrement'] as const;

/** Raw stored control string (workflow vocabulary). */
export type SeedControlValue = (typeof SEED_CONTROL_VALUES)[number];

/**
 * Type guard for a raw control string. Callers use this to decide whether a
 * widget slot really IS a control slot before adopting it positionally (see
 * resolveControlIndex) — parseSeedControlMode() alone cannot answer that
 * because it maps unknown input to the no-op.
 */
export function isSeedControlValue(value: unknown): value is SeedControlValue {
    return typeof value === 'string' && (SEED_CONTROL_VALUES as readonly string[]).includes(value);
}

/**
 * Normalize a stored control string into a behavior.
 *
 * `fixed` → `keep` (alias). Absent/unknown/empty values also resolve to
 * `keep`: a seed must never be advanced because of a string we do not
 * understand (e.g. a control mode added by a newer ComfyUI than this
 * registry knows about).
 */
export function parseSeedControlMode(value: unknown): SeedControlMode {
    if (value === 'randomize' || value === 'increment' || value === 'decrement') {
        return value;
    }
    return 'keep';
}

// ── Random integer generation ───────────────────────────────────────────────

/** Uniform random source returning [0, 1). Injectable so tests are exact. */
export type RandomSource = () => number;

/**
 * Structural shape of the Web Crypto slice used here — declared locally so
 * this module compiles without depending on the DOM or Node global typings.
 */
type CryptoLike = { getRandomValues?: (array: Uint32Array) => Uint32Array };

/** Largest integer a JS double represents exactly (2^53 - 1). */
const SAFE_MAX = Number.MAX_SAFE_INTEGER;
/** Smallest such integer. */
const SAFE_MIN = Number.MIN_SAFE_INTEGER;
/** 2^26 — the multiplier that folds a 26-bit word into the 53-bit mantissa. */
const TWO_POW_26 = 67_108_864;
/** 2^53 — the divisor that maps the assembled 53-bit integer into [0, 1). */
const TWO_POW_53 = 9_007_199_254_740_992;

/**
 * Uniform [0,1) from the platform CSPRNG, falling back to Math.random() when
 * Web Crypto is unavailable (older SSR runtimes).
 *
 * 53 significant bits are assembled — 27 from the first word, 26 from the
 * second — which is the full resolution of a JS double. That matters because
 * seed ranges are enormous (ComfyUI declares 0xffffffffffffffff ≈ 1.8e19,
 * i.e. larger than 2^53): `lo + floor(unit * span)` stays uniformly spread
 * across the whole span only when `unit` carries all 53 bits.
 *
 * The check is per call (not hoisted) so a runtime that installs Web Crypto
 * after module load still gets cryptographic values.
 */
const cryptoRandomUnit: RandomSource = () => {
    const cryptoApi = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
    if (!cryptoApi?.getRandomValues) return Math.random();
    const words = new Uint32Array(2);
    cryptoApi.getRandomValues(words);
    const high = words[0] >>> 5; // 27 bits (keep the top of the double)
    const low = words[1] >>> 6; // 26 bits (fill the mantissa exactly)
    return (high * TWO_POW_26 + low) / TWO_POW_53;
};

/** Options for randomSeedInteger(). */
export type RandomSeedOptions = {
    /** Lower bound (inclusive). Defaults to 0. */
    min?: number;
    /** Upper bound (inclusive). Defaults to Number.MAX_SAFE_INTEGER. */
    max?: number;
    /** Override the random source (tests, deterministic replays). */
    random?: RandomSource;
};

/**
 * Clamp a declared widget bound into the safe-integer window.
 * Non-finite/absent bounds fall back; 0xffffffffffffffff (the common seed
 * maximum) collapses to 2^53-1 because anything above it is not representable.
 */
const safeBound = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(Math.trunc(value), SAFE_MIN), SAFE_MAX);
};

/** Round + clamp a seed into a target's declared window. */
const clampSeed = (value: number, min: number, max: number): number =>
    Math.min(Math.max(Math.round(value), min), max);

/**
 * Coerce a widget value to an integer seed.
 * A seed slot normally holds a number, but workflows saved by other tools may
 * carry it as a numeric string; anything unusable falls back to `fallback`.
 */
const toSeedNumber = (value: unknown, fallback: number): number => {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return Math.round(parsed);
    }
    return fallback;
};

/**
 * A uniform integer inside [min, max] (both inclusive) — the `randomize` mode.
 *
 * Bounds are clamped to the safe-integer window and made inclusive with the
 * `+1` span; the span is capped at 2^53 because `floor(unit * span)` cannot
 * express more than that anyway. The unit is clamped into [0, 1-ε] so a
 * misbehaving injected source can never produce `hi + 1`.
 */
export function randomSeedInteger(options: RandomSeedOptions = {}): number {
    const random = options.random ?? cryptoRandomUnit;
    const lo = safeBound(options.min, 0);
    const hi = Math.max(safeBound(options.max, SAFE_MAX), lo);
    const span = Math.min(hi - lo + 1, SAFE_MAX + 1);
    const unit = random();
    const bounded = Number.isFinite(unit) ? Math.min(Math.max(unit, 0), 1 - Number.EPSILON) : 0;
    return Math.min(lo + Math.floor(bounded * span), hi);
}

// ── Seed ↔ control pairing ──────────────────────────────────────────────────

/**
 * One seed widget of a node, resolved against the registry layout.
 * `valueIndex`/`controlIndex` are `widgets_values` indices (the same indices
 * UIWidget.index and applyWidgetEditsToRaw use).
 */
export type SeedControlTarget = {
    /** widgets_values index of the seed value slot. */
    valueIndex: number;
    /** Registry name of the seed input ("seed", "noise_seed"). */
    valueName: string;
    /** widgets_values index of the control-mode slot, or null when the node
     *  carries no control slot at all (the mode then comes from the registry
     *  default, or resolves to the `keep` no-op). */
    controlIndex: number | null;
    /** Resolved behavior for this node instance. */
    mode: SeedControlMode;
    /** Inclusive lower bound (safe-integer window). */
    min: number;
    /** Inclusive upper bound (safe-integer window). */
    max: number;
    /** increment/decrement distance; at least 1. */
    step: number;
};

/**
 * A seed slot must be an integer widget. COMBO/FLOAT widgets never carry
 * `linkedTo` today, but the guard keeps a future declaration from making this
 * executor round a float or a string.
 */
const isIntegerWidget = (def: WidgetDef): boolean => def.widgetType === 'INT';

/** Find the widgets_values slot for a registry index (UIWidget.index, not array position). */
const findWidget = (node: UINode, index: number): UIWidget | undefined =>
    node.widgets.find((widget) => widget.index === index);

/**
 * Locate the control-mode slot for a seed widget.
 *
 *   1. The registered companion — a layout widget whose `name` equals
 *      `def.linkedTo` (KSampler, KSamplerAdvanced, Seed (rgthree),
 *      ClownsharKSampler_Beta all register it).
 *   2. Positional fallback: ComfyUI appends the control widget immediately
 *      after its target, and some registry entries deliberately omit it
 *      (RandomNoise.ts:12-24 registers `noise_seed` + `linkedTo` without the
 *      companion; PrimitiveInt.ts:8-11 documents the same omission for its
 *      control-mode slot). The next slot is adopted ONLY when it actually
 *      holds a control string — never guessed, because widgets_values is
 *      positional and a wrong guess would randomize a non-seed field.
 */
const resolveControlIndex = (
    node: UINode,
    layout: NodeWidgetLayout,
    def: WidgetDef,
    valueIndex: number,
): number | null => {
    if (!def.linkedTo) return null;
    const registered = layout.widgets.findIndex((widget) => widget.name === def.linkedTo);
    if (registered >= 0) return registered;
    const next = findWidget(node, valueIndex + 1);
    return next && isSeedControlValue(next.value) ? next.index : null;
};

/**
 * ComfyUI's virtual subgraph I/O nodes: '-10' is the subgraph's own inputNode,
 * '-20' its outputNode (see BoundaryLink / flattenSubgraphNodes in
 * workflow-prompt.ts:252-333). flattenSubgraphNodes DROPS connections sourced
 * from them, so a seed wired to a subgraph input port submits its WIDGET value
 * — exactly the reported shape (a KSampler nested in a subgraph, its header
 * showing `seed → -10[4] INT`, seed 0 + "randomize" never advancing). Such a
 * connection must therefore NOT disqualify the seed from advancing.
 */
const SENTINEL_SOURCE_IDS = new Set(['-10', '-20']);

/**
 * Does a real producer feed this input? Only then does the link override the
 * widget in the prompt (workflow-prompt.ts:186-190), making an advance
 * pointless. Sentinel-sourced and dangling links are dropped at serialization
 * time and fall back to the widget value, so they count as "not wired".
 */
const isWiredToProducer = (node: UINode, inputName: string): boolean =>
    node.connections.some(
        (conn) => conn.name === inputName && !SENTINEL_SOURCE_IDS.has(String(conn.sourceNodeId)),
    );

/**
 * Resolve every seed widget of ONE node into a SeedControlTarget.
 *
 * Participating widgets are exactly those the registry pairs through
 * WidgetDef.linkedTo — that declaration IS the "this node has a seed" fact,
 * so no consumer has to hardcode node types or input names.
 *
 * Skipped on purpose:
 *   • disabled (mode 2) / bypassed (mode 4) nodes — they are excluded from the
 *     API prompt (uiNodesToApiPrompt), so advancing their seeds would churn the
 *     workflow without changing what the pod executes;
 *   • a seed converted to an input AND fed by a real producer — the link
 *     overrides the widget in the prompt (workflow-prompt.ts:186-190), same
 *     reasoning; sentinel-sourced links do not count (see isWiredToProducer);
 *   • registry indices with no widget in this instance (nothing to submit).
 */
export function resolveSeedControls(node: UINode): SeedControlTarget[] {
    if (node.mode === 2 || node.mode === 4) return [];
    const layout = comfyNodeRegistry[node.classType];
    if (!layout) return [];

    const targets: SeedControlTarget[] = [];
    layout.widgets.forEach((def, valueIndex) => {
        if (!def.linkedTo || !isIntegerWidget(def)) return;
        const slot = findWidget(node, valueIndex);
        if (!slot) return;
        if (isWiredToProducer(node, def.name)) return;

        const controlIndex = resolveControlIndex(node, layout, def, valueIndex);
        const controlSlot = controlIndex === null ? undefined : findWidget(node, controlIndex);
        // Stored slot value wins; a node whose control slot is missing from
        // widgets_values falls back to the registry default (KSampler's is
        // "randomize", matching ComfyUI's own node-creation default); no
        // default at all resolves to the no-op.
        const controlDefault =
            controlIndex === null
                ? undefined
                : layout.widgets[controlIndex]?.default;
        const mode = parseSeedControlMode(controlSlot?.value ?? controlDefault);

        targets.push({
            valueIndex,
            valueName: def.name,
            controlIndex,
            mode,
            min: safeBound(def.min, 0),
            max: safeBound(def.max, SAFE_MAX),
            step: Math.max(safeBound(def.step, 1), 1),
        });
    });
    return targets;
}

// ── Value arithmetic ────────────────────────────────────────────────────────

/**
 * Compute the seed value a mode produces from the current one.
 *
 * The result is what the caller should BOTH submit and store (see the
 * semantics note at the top of the file). `keep` returns the current value
 * unchanged after integer coercion, so calling this for a no-op is harmless —
 * but applySeedControls() skips no-ops entirely so no spurious change is
 * reported.
 *
 * increment/decrement clamp at the bounds instead of wrapping: wrapping a seed
 * from max back to 0 would silently replay an early seed, while a clamp leaves
 * a visible, inspectable value.
 */
export function nextSeedValue(
    value: unknown,
    target: Pick<SeedControlTarget, 'mode' | 'min' | 'max' | 'step'>,
    random?: RandomSource,
): number {
    const current = clampSeed(toSeedNumber(value, target.min), target.min, target.max);
    switch (target.mode) {
        case 'randomize':
            return randomSeedInteger({ min: target.min, max: target.max, random });
        case 'increment':
            return clampSeed(current + target.step, target.min, target.max);
        case 'decrement':
            return clampSeed(current - target.step, target.min, target.max);
        default:
            return current;
    }
}

// ── Tree execution ──────────────────────────────────────────────────────────

/** One seed this pass advanced — the audit trail of a run. */
export type SeedControlChange = {
    /** Node id in the tree the executor was given (may be renumbered). */
    nodeId: string;
    /** widgets_values index of the advanced seed. */
    widgetIndex: number;
    /** Registry name of the advanced seed ("seed" / "noise_seed"). */
    widgetName: string;
    /** Behavior that produced the new value (never `keep`). */
    mode: Exclude<SeedControlMode, 'keep'>;
    /** Value replaced. */
    from: number;
    /** Value now in the tree — exactly what the next serialization submits. */
    to: number;
};

/** Options for applySeedControls(). */
export type ApplySeedControlsOptions = {
    /** Override the random source (tests, deterministic replays). */
    random?: RandomSource;
};

/**
 * Advance every seed in a node tree according to its Control After Generate
 * mode, returning a NEW tree plus the list of changes.
 *
 * Purity/identity contract (what makes this safe for React state):
 *   • the input tree is never mutated;
 *   • untouched nodes, untouched widget arrays and untouched subgraph arrays
 *     keep their identity, so a setState(tree) with zero changes causes no
 *     re-render churn;
 *   • a change replaces only the seed widget object, its node object, and the
 *     ancestor chain of that node.
 *
 * Subgraphs are walked recursively: wrapper nodes hold no executable
 * class_type, and flattenSubgraphNodes() (workflow-prompt.ts:252) is what puts
 * their internals into the prompt — so the seeds inside them must advance too.
 *
 * The caller commits the returned tree, THEN serializes it. That ordering is
 * the whole point: the serialized document (applyWidgetEditsToRaw /
 * editorTreeToApiPrompt) must contain the advanced value, not the previous one.
 */
export function applySeedControls(
    nodes: ReadonlyArray<UINode>,
    options: ApplySeedControlsOptions = {},
): { nodes: UINode[]; changes: SeedControlChange[] } {
    const changes: SeedControlChange[] = [];

    const walk = (list: ReadonlyArray<UINode>): UINode[] =>
        list.map((node) => {
            // Recurse first — a wrapper's internals may change even when the
            // wrapper itself carries no widgets.
            const inner = node.subgraphNodes && node.subgraphNodes.length > 0 ? walk(node.subgraphNodes) : null;
            const innerChanged =
                inner !== null && inner.some((child, index) => child !== node.subgraphNodes![index]);
            let result: UINode = innerChanged ? { ...node, subgraphNodes: inner! } : node;

            const targets = resolveSeedControls(node).filter((target) => target.mode !== 'keep');
            if (targets.length === 0) return result;

            let widgets = node.widgets;
            for (const target of targets) {
                const slot = widgets.find((widget) => widget.index === target.valueIndex);
                if (!slot) continue;
                const from = clampSeed(toSeedNumber(slot.value, target.min), target.min, target.max);
                const to = nextSeedValue(slot.value, target, options.random);
                // increment/decrement already at a bound produce the same
                // number — report nothing rather than a no-op change.
                if (to === from) continue;
                if (widgets === node.widgets) widgets = node.widgets.slice();
                widgets = widgets.map((widget) =>
                    widget.index === target.valueIndex ? { ...widget, value: to } : widget,
                );
                changes.push({
                    nodeId: node.id,
                    widgetIndex: target.valueIndex,
                    widgetName: target.valueName,
                    mode: target.mode as Exclude<SeedControlMode, 'keep'>,
                    from,
                    to,
                });
            }
            if (widgets !== node.widgets) result = { ...result, widgets };
            return result;
        });

    return { nodes: walk(nodes), changes };
}
