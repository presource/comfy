import type { Meta } from '@storybook/react';
import React from 'react';
import { ComfyUIKJNodes } from './index';
import { NodeRegistryListing } from '../registry-listing';

const meta: Meta = {
    // Pack folders label themselves verbatim (their directory name), so this
    // sits beside 'Presource/Comfy/ComfyUI' (core) and the other pack titles.
    title: 'Presource/Comfy/ComfyUI-KJNodes',
};

export default meta;

// Renders ALL KJNodes pack nodes (grouped by category) straight from the
// registry record — auto-syncs when the pack changes.
export const Nodes = {
    render: () => <NodeRegistryListing records={[ComfyUIKJNodes]} />,
};
