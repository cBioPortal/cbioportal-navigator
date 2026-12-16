import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const promptsDir = new URL('../../prompts/', import.meta.url);

test('prompts give the filter values the portal accepts for mutated vs not mutated', () => {
    for (const file of readdirSync(promptsDir)) {
        const text = readFileSync(new URL(file, promptsDir), 'utf8');
        assert.doesNotMatch(
            text,
            /"value":\s*"(Mutated|Not Mutated)"/,
            `${file} uses a display label; the API matches MUTATED / NOT_MUTATED`
        );
    }
});
