import type { Meta } from '@storybook/react';
import React from 'react';
import { comfyNodeRegistry } from './index';
import type { NodeWidgetLayout } from './types';
// Pack records subtracted from the flat registry so THIS listing shows only
// the top-level core ComfyUI nodes — each pack folder's own story owns the rest.
import { vhsNodes } from './ComfyUI-VideoHelperSuite';
import { ComfyUIKJNodes } from './ComfyUI-KJNodes';
import { rgthreeNodes } from './rgthree-comfy';
import { res4lyfNodes } from './RES4LYF';
import { ggufNodes } from './ComfyUI-GGUF';
import { cloudClientNodes } from './ComfyUI-CloudClient';
import { tensNodes } from './10S-Comfy-nodes';
import { krea2editNodes } from './comfyui-krea2edit';
import { NodeRegistryListing } from './registry-listing';

// Core = every comfyNodeRegistry key not owned by a pack record. The direct
// imports ClownsharKSampler_Beta / TextBox1 also live inside res4lyfNodes, so
// the RES4LYF story lists them and they are excluded here (no double listing).
const packKeys: Record<string, boolean> = {};
[vhsNodes, ComfyUIKJNodes, rgthreeNodes, res4lyfNodes, ggufNodes, cloudClientNodes, tensNodes, krea2editNodes].forEach(
    record => {
        Object.keys(record).forEach(key => {
            packKeys[key] = true;
        });
    },
);

const coreRecord: Record<string, NodeWidgetLayout> = {};
Object.keys(comfyNodeRegistry).forEach(key => {
    if (!packKeys[key]) {
        coreRecord[key] = comfyNodeRegistry[key];
    }
});

const meta: Meta = {
    // The top-level registry folder is labeled 'ComfyUI' (the pack folders keep
    // their verbatim directory names in their own stories, e.g. 'RES4LYF').
    title: 'Presource/Comfy/ComfyUI',
};

export default meta;

export const Nodes = {
    render: () => <NodeRegistryListing records={[coreRecord]} />,
};
