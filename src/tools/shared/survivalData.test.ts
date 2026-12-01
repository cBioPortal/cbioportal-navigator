import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSurvivalData, hasSurvivalAttributePair } from './survivalData.js';

test('OS_STATUS + OS_MONTHS is a survival pair', () => {
    assert.equal(
        hasSurvivalAttributePair(['AGE', 'OS_STATUS', 'OS_MONTHS']),
        true
    );
});

test('unpaired time and status attributes are not a survival pair', () => {
    // prad_mcspc_mskcc_2020 has OS_SMP_MONTHS and SURVIVAL_STATUS only
    assert.equal(
        hasSurvivalAttributePair([
            'OS_SMP_MONTHS',
            'SURVIVAL_STATUS',
            'SMP_CRPC_MONTHS',
            'SOMATIC_STATUS',
        ]),
        false
    );
});

test('rejects survival for a study without a pair and names the unpaired attributes', async () => {
    const problem = await checkSurvivalData(
        ['prad_mcspc_mskcc_2020'],
        async () => ['OS_SMP_MONTHS', 'SURVIVAL_STATUS']
    );
    assert.ok(problem);
    assert.match(problem, /OS_SMP_MONTHS, SURVIVAL_STATUS/);
});

test('allows survival when any study in a multi-study query has a pair', async () => {
    const problem = await checkSurvivalData(['a', 'b'], async () => [
        'VITAL_STATUS',
        'DFS_STATUS',
        'DFS_MONTHS',
    ]);
    assert.equal(problem, null);
});

test('does not block navigation when the attribute lookup fails', async () => {
    const problem = await checkSurvivalData(['x'], async () => {
        throw new Error('network');
    });
    assert.equal(problem, null);
});
