// Parameters mirrored from the monorepo root .storybook/preview.ts so the
// standalone Storybook behaves identically (action-arg regex, docs arg-type
// extraction, control matchers).
export const parameters = {
    actions: { argTypesRegex: '^on[A-Z].*' },
    docs: {
        extractArgTypes: () => ({})
    },
    controls: {
        matchers: {
            color: /(background|color)$/i,
            date: /Date$/
        }
    }
};
