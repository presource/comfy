import type { Meta } from '@storybook/react';
import React from 'react';
import { vhsNodes } from './index';
import { NodeRegistryListing } from '../registry-listing';

const meta: Meta = {
    // Pack folders label themselves verbatim (their directory name).
    title: 'Presource/Comfy/ComfyUI-VideoHelperSuite',
};

export default meta;

// Renders ALL VideoHelperSuite pack nodes (grouped by category) straight from
// the registry record — auto-syncs when the pack changes.
export const Nodes = {
    render: () => <NodeRegistryListing records={[vhsNodes]} />,
};
