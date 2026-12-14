import type { NodeWidgetLayout } from './types';

// SkipLayerGuidanceDiTSimple (comfy_extras/nodes_slg.py) receives the model
// through a connection, so only the four scalar controls occupy
// widgets_values and need positional registry definitions here.
// Source: https://github.com/comfyanonymous/ComfyUI/blob/master/comfy_extras/nodes_slg.py
export const SkipLayerGuidanceDiTSimple: NodeWidgetLayout = {
    nodeType: 'SkipLayerGuidanceDiTSimple',
    displayName: 'Skip Layer Guidance DiT Simple',
    category: 'advanced/guidance',
    github: {
        repo: 'https://github.com/comfyanonymous/ComfyUI',
        path: 'comfy_extras/nodes_slg.py',
        extension: 'ComfyUI',
    },
    widgets: [
        {
            name: 'double_layers',
            label: 'Double Layers',
            widgetType: 'STRING',
            default: '7, 8, 9',
            multiline: false,
            advanced: true,
            tooltip: 'Comma-separated transformer double-block indices whose layers are skipped for the negative pass.',
        },
        {
            name: 'single_layers',
            label: 'Single Layers',
            widgetType: 'STRING',
            default: '7, 8, 9',
            multiline: false,
            advanced: true,
            tooltip: 'Comma-separated transformer single-block indices whose layers are skipped for the negative pass.',
        },
        {
            name: 'start_percent',
            label: 'Start Percent',
            widgetType: 'FLOAT',
            default: 0.0,
            min: 0.0,
            max: 1.0,
            step: 0.001,
            advanced: true,
        },
        {
            name: 'end_percent',
            label: 'End Percent',
            widgetType: 'FLOAT',
            default: 1.0,
            min: 0.0,
            max: 1.0,
            step: 0.001,
            advanced: true,
        },
    ],
};
