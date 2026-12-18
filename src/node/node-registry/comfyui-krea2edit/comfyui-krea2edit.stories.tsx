import type { Meta } from '@storybook/react';
import React from 'react';
import { krea2editNodes } from './index';
import { NodeRegistryListing } from '../registry-listing';

const meta: Meta = {
    // Pack folders label themselves verbatim (their directory name).
    title: 'Presource/Comfy/comfyui-krea2edit',
};

export default meta;

// Renders ALL krea2edit pack nodes (grouped by category) straight from the
// registry record — auto-syncs when the pack changes.
export const Nodes = {
    render: () => <NodeRegistryListing records={[krea2editNodes]} />,
};
