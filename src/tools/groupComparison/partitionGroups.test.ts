import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partitionGroups } from '../navigateToGroupComparison.js';

const mutated = {
    name: 'TP53 mutated',
    studyViewFilter: {
        geneFilters: [
            {
                molecularProfileIds: ['brca_tcga_pan_can_atlas_2018_mutations'],
                geneQueries: [[{ hugoGeneSymbol: 'TP53' }]],
            },
        ],
    },
};

test('splits filter groups from the complement group', () => {
    const { filterGroups, unselectedGroup } = partitionGroups([
        mutated,
        { name: 'TP53 wild-type', isUnselected: true },
    ]);
    assert.deepEqual(filterGroups, [mutated]);
    assert.deepEqual(unselectedGroup, {
        name: 'TP53 wild-type',
        isUnselected: true,
    });
});

test('rejects a complement group that also has a filter', () => {
    assert.throws(
        () =>
            partitionGroups([
                mutated,
                {
                    name: 'TP53 wild-type',
                    isUnselected: true,
                    studyViewFilter: { genomicProfiles: [['mutations']] },
                },
            ]),
        /sets both isUnselected and studyViewFilter.*top-level studyViewFilter/s
    );
});

test('rejects a group with neither a filter nor isUnselected', () => {
    assert.throws(
        () => partitionGroups([mutated, { name: 'empty' }]),
        /needs either a studyViewFilter or isUnselected/
    );
});

test('rejects two complement groups', () => {
    assert.throws(
        () =>
            partitionGroups([
                mutated,
                { name: 'a', isUnselected: true },
                { name: 'b', isUnselected: true },
            ]),
        /At most one group/
    );
});
