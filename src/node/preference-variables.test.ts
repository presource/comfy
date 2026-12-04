// Preference-variable resolver contract — pinned against the behavior the
// dashboard relied on before the resolver moved here. Import through `./index`
// so this suite also guards the public `@presource/comfy` barrel export.
import { describe, expect, it } from 'vitest';
import { replacePreferenceVariables } from './index';

describe('replacePreferenceVariables', () => {
    it('replaces repeated, embedded, complete, and missing tokens', () => {
        const raw = {
            '1': {
                class_type: 'TextBox',
                inputs: {
                    embedded: 'Hello {{name}} — {{name}}.',
                    completeNumber: '{{count}}',
                    completeBoolean: '{{enabled}}',
                    missing: 'before{{missing}}after',
                    array: ['{{name}}', '{{unknown}}']
                }
            }
        };

        const prepared = replacePreferenceVariables(raw, {
            name: { current: 'Ada' },
            count: { current: 3 },
            enabled: { current: true }
        });

        // Complete tokens keep their JSON type (number/boolean); embedded and
        // missing tokens become text, and unresolved tokens become ''.
        expect(prepared).toEqual({
            '1': {
                class_type: 'TextBox',
                inputs: {
                    embedded: 'Hello Ada — Ada.',
                    completeNumber: 3,
                    completeBoolean: true,
                    missing: 'beforeafter',
                    array: ['Ada', '']
                }
            }
        });
    });

    it('resolves nested references, object payloads, object keys, and cycles', () => {
        const raw = {
            '1': {
                class_type: 'TextBox',
                inputs: {
                    nested: '{{greeting}}',
                    object: '{{payload}}',
                    '{{key}}': 'value',
                    cycle: '{{cycle}}',
                    mutual: '{{mutualA}}'
                }
            }
        };

        const compiled = replacePreferenceVariables(raw, {
            greeting: { current: 'Hello {{name}}' },
            name: { current: 'Ada' },
            payload: { current: { enabled: true, count: 2 } },
            key: { current: 'resolved' },
            cycle: { current: '{{cycle}}' },
            mutualA: { current: '{{mutualB}}' },
            mutualB: { current: '{{mutualA}}' }
        });

        // Nested references are resolved before insertion; direct and mutual
        // cycles are cut to '' so the result contains no introduced tokens.
        expect(compiled).toEqual({
            '1': {
                class_type: 'TextBox',
                inputs: {
                    nested: 'Hello Ada',
                    object: { enabled: true, count: 2 },
                    resolved: 'value',
                    cycle: '',
                    mutual: ''
                }
            }
        });
        expect(JSON.stringify(compiled)).not.toContain('{{');
    });

    it('replaces every token with the empty string when no profile is given', () => {
        const compiled = replacePreferenceVariables({
            '1': { class_type: 'TextBox', inputs: { value: 'a{{notConfigured}}b', complete: '{{notConfigured}}' } }
        });

        expect(compiled).toEqual({
            '1': { class_type: 'TextBox', inputs: { value: 'ab', complete: '' } }
        });
    });

    it('selects the current version, falls back to the first version, and treats invalid values as missing', () => {
        const compiled = replacePreferenceVariables(
            {
                currentWins: '{{pick}}',
                nullCurrent: '{{nullCurrent}}',
                undefinedCurrent: '{{undefinedCurrent}}',
                customOnly: '{{customOnly}}',
                emptyVersions: '{{emptyVersions}}',
                objectIsVersionMap: '{{objectIsVersionMap}}',
                scalar: '{{scalar}}'
            },
            {
                pick: { old: 'old', current: 'chosen', later: 'later' },
                nullCurrent: { current: null, fallback: 'fallback' },
                undefinedCurrent: { current: undefined, fallback: 'fallback' },
                customOnly: { release: 'fallback' },
                emptyVersions: {},
                objectIsVersionMap: { a: 1 },
                scalar: 'direct'
            }
        );

        // `current` is canonical; a non-null current wins over every other
        // persisted version. Without `current`, the first own enumerable
        // version is used. Null/undefined/empty version maps resolve to ''.
        expect(compiled).toEqual({
            currentWins: 'chosen',
            nullCurrent: '',
            undefinedCurrent: '',
            customOnly: 'fallback',
            emptyVersions: '',
            objectIsVersionMap: 1,
            scalar: 'direct'
        });
    });

    it('trims token names and leaves unmatched braces as literal text', () => {
        const compiled = replacePreferenceVariables(
            {
                complete: '{{  name  }}',
                embedded: 'a {{ name }} b',
                open: '{{name',
                close: 'name}}',
                nestedBrace: '{{a{b}}',
                singleBrace: '{name}'
            },
            { name: { current: 'Ada' } }
        );

        expect(compiled).toEqual({
            complete: 'Ada',
            embedded: 'a Ada b',
            open: '{{name',
            close: 'name}}',
            nestedBrace: '{{a{b}}',
            singleBrace: '{name}'
        });
    });

    it('JSON-encodes object and array values embedded inside strings', () => {
        const compiled = replacePreferenceVariables(
            {
                embeddedObject: 'payload={{payload}}',
                embeddedArray: 'list={{list}}',
                completeObject: '{{payload}}',
                completeArray: '{{list}}'
            },
            {
                payload: { current: { enabled: true, count: 2 } },
                list: { current: [1, 'two'] }
            }
        );

        expect(compiled).toEqual({
            embeddedObject: 'payload={"enabled":true,"count":2}',
            embeddedArray: 'list=[1,"two"]',
            completeObject: { enabled: true, count: 2 },
            completeArray: [1, 'two']
        });
    });

    it('resolves tokens in object keys and stringifies key values', () => {
        const compiled = replacePreferenceVariables(
            {
                '{{key}}': 'a',
                'pre-{{key}}': 'b',
                '{{objectKey}}': 'c'
            },
            {
                key: { current: 'resolved' },
                objectKey: { current: { a: 1 } }
            }
        );

        expect(compiled).toEqual({
            resolved: 'a',
            'pre-resolved': 'b',
            '{"a":1}': 'c'
        });
    });

    it('falls back to the empty string when an embedded value cannot be JSON-encoded', () => {
        const compiled = replacePreferenceVariables(
            {
                embedded: 'before{{big}}after',
                complete: '{{big}}'
            },
            { big: { current: 10n } }
        );

        // JSON.stringify throws on BigInt; the resolver must not leak the
        // raw value into an embedded string. A complete token still passes
        // the resolved primitive through unchanged (existing semantics).
        expect(compiled).toEqual({
            embedded: 'beforeafter',
            complete: 10n
        });
    });

    it('preserves non-token primitives in nested arrays and objects', () => {
        const compiled = replacePreferenceVariables(
            {
                nested: {
                    number: 1,
                    boolean: true,
                    null: null,
                    list: [2, '{{name}}', false]
                }
            },
            { name: { current: 'Ada' } }
        );

        expect(compiled).toEqual({
            nested: {
                number: 1,
                boolean: true,
                null: null,
                list: [2, 'Ada', false]
            }
        });
    });

    it('returns a fresh structure without mutating the input or preferences', () => {
        const raw = {
            '1': { class_type: 'TextBox', inputs: { text: '{{name}}', list: ['{{name}}'] } }
        };
        const preferences = { name: { current: 'Ada' } };

        const compiled = replacePreferenceVariables(raw, preferences);

        expect(compiled).toEqual({
            '1': { class_type: 'TextBox', inputs: { text: 'Ada', list: ['Ada'] } }
        });
        expect(raw).toEqual({
            '1': { class_type: 'TextBox', inputs: { text: '{{name}}', list: ['{{name}}'] } }
        });
        expect(preferences).toEqual({ name: { current: 'Ada' } });
        expect(compiled).not.toBe(raw);
        expect(compiled['1']).not.toBe(raw['1']);
    });
});
