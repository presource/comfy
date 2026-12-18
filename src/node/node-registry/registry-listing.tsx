import React from 'react';
import type { NodeWidgetLayout } from './types';

// =============================================================================
// Shared Storybook listing renderer for the node registry packs.
// =============================================================================
//
// One story per registry pack (the *.stories.tsx files beside/above these
// folders) renders EVERY node of that pack straight from its Record export, so
// the listings auto-sync whenever the registry changes — there are no
// per-node stories to maintain. Nodes are grouped by `category`, then each
// node shows displayName/nodeType, its ordered widget defs (name, label,
// widgetType, COMBO options) and its GitHub source link.
//
// Deliberately NOT a story file: the name carries no '.stories.' infix, so no
// Storybook glob (this package's .storybook/main.ts or the monorepo root
// config) indexes it, and comfy's vitest coverage ('src/**/*.ts') never sees
// it either. Plain inline styles only — like the sibling @presource/react
// stories — because the package has no styling runtime of its own.
// =============================================================================

/** Minimal table-cell padding so widget tables stay readable without CSS. */
const cellStyle: React.CSSProperties = { border: '1px solid #444', padding: '2px 6px', textAlign: 'left' };

/** Renders one node: identity line (display name, node type, source link) + widget table. */
function NodeBlock(props: { node: NodeWidgetLayout }) {
    const node = props.node;
    return (
        <div style={{ marginBottom: 16 }}>
            <div>
                <strong>{node.displayName}</strong>{' '}
                <code>{node.nodeType}</code>{' '}
                {node.github ? (
                    // Link text drops the github.com prefix for density; the href
                    // keeps the full URL. `path` points at the Python source file.
                    <a href={node.github.repo} target="_blank" rel="noreferrer">
                        {node.github.repo.replace(/^https?:\/\/github\.com\//, '')}
                        {node.github.path ? ` / ${node.github.path}` : ''}
                    </a>
                ) : '(no source link)'}
            </div>
            {node.widgets.length === 0 ? (
                <em>connection-only — no widgets</em>
            ) : (
                <table style={{ borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                        <tr>
                            <th style={cellStyle}>widget</th>
                            <th style={cellStyle}>label</th>
                            <th style={cellStyle}>type</th>
                            <th style={cellStyle}>options</th>
                        </tr>
                    </thead>
                    <tbody>
                        {node.widgets.map((widget, index) => (
                            // Index key: widget lists are static per registry
                            // revision and names may repeat within a node.
                            <tr key={index}>
                                <td style={cellStyle}>{widget.name}</td>
                                <td style={cellStyle}>{widget.label}</td>
                                <td style={cellStyle}>{widget.widgetType}</td>
                                <td style={cellStyle}>{widget.options ? widget.options.join(', ') : ''}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}

/**
 * Full listing of every node across the given registry records.
 *
 * @param records one or more `Record<string, NodeWidgetLayout>` pack exports
 * (e.g. res4lyfNodes) or a synthesized core record. Keys are node types;
 * duplicate keys across records are shown once (defensive — comfyNodeRegistry
 * spreads would already have dropped any collision).
 */
export function NodeRegistryListing(props: { records: Record<string, NodeWidgetLayout>[] }) {
    // Flatten every record into one node list, deduped by registry key.
    const seen: Record<string, boolean> = {};
    const nodes: NodeWidgetLayout[] = [];
    props.records.forEach(record => {
        Object.keys(record).forEach(key => {
            if (!seen[key]) {
                seen[key] = true;
                nodes.push(record[key]);
            }
        });
    });

    // Group by category, categories sorted; nodes inside a category sorted by
    // nodeType so the listing is stable across renders/registry edits.
    const grouped: Record<string, NodeWidgetLayout[]> = {};
    nodes.forEach(node => {
        if (!grouped[node.category]) {
            grouped[node.category] = [];
        }
        grouped[node.category].push(node);
    });
    const categories = Object.keys(grouped).sort();

    return (
        <div style={{ fontFamily: 'monospace', fontSize: 13 }}>
            <p>
                {nodes.length} nodes across {categories.length} categories.
            </p>
            {categories.map(category => (
                <div key={category} style={{ marginBottom: 24 }}>
                    <h3>
                        {category} ({grouped[category].length})
                    </h3>
                    {grouped[category]
                        .slice()
                        .sort((a, b) => (a.nodeType < b.nodeType ? -1 : a.nodeType > b.nodeType ? 1 : 0))
                        .map(node => (
                            <NodeBlock key={node.nodeType} node={node} />
                        ))}
                </div>
            ))}
        </div>
    );
}
