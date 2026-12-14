import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studySearchText } from './studyResolver.js';

test('search text includes linked resource names', () => {
    const text = studySearchText({
        studyId: 'luad_tcga_pan_can_atlas_2018',
        name: 'Lung Adenocarcinoma (TCGA, PanCancer Atlas)',
        resources: [
            {
                resourceId: 'IDC_OHIF_CT',
                displayName: 'Computed Tomography',
                patientCount: 60,
            },
        ],
    });
    assert.ok(text.includes('computed tomography'));
    assert.ok(text.includes('lung adenocarcinoma'));
});

test('search text works without resources', () => {
    assert.equal(
        studySearchText({ studyId: 'acc_tcga', name: 'Adrenocortical' }),
        'acc_tcga adrenocortical'
    );
});
