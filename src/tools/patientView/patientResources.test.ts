import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ResourceDefinition } from 'cbioportal-ts-api-client';
import {
    checkPatientResource,
    findPatientsWithResource,
    resourceTabId,
    toPatientResources,
    toStudyResources,
} from './patientResources.js';

const row = (resourceId: string, displayName: string) => ({
    resourceId,
    resourceDefinition: { displayName } as ResourceDefinition,
});

const resources = async () => [
    { resourceId: 'IDC_OHIF_CT', displayName: 'Computed Tomography' },
    { resourceId: 'IDC_SLIM', displayName: 'Slide Microscopy' },
];

test('resource tab ID uses the PatientView openResource_ prefix', () => {
    assert.equal(resourceTabId('IDC_SLIM'), 'openResource_IDC_SLIM');
});

test('lists each resource once and leaves out whole-slide images', () => {
    assert.deepEqual(
        toPatientResources([
            row('IDC_SLIM', 'Slide Microscopy'),
            row('WSI_PATIENT', 'Whole Slide Image'),
            row('IDC_SLIM', 'Slide Microscopy'),
            row('IDC_OHIF_CT', 'Computed Tomography'),
            row('WSI_SAMPLE', 'Whole Slide Image'),
        ]),
        [
            { resourceId: 'IDC_SLIM', displayName: 'Slide Microscopy' },
            { resourceId: 'IDC_OHIF_CT', displayName: 'Computed Tomography' },
        ]
    );
});

test('returns the display name of a resource the patient has', async () => {
    const check = await checkPatientResource(
        'kirc_tcga_pan_can_atlas_2018',
        { patientId: 'TCGA-B0-5402' },
        'IDC_OHIF_CT',
        resources
    );
    assert.deepEqual(check, { displayName: 'Computed Tomography' });
});

test('rejects a resource the patient lacks and names the ones it has', async () => {
    const check = await checkPatientResource(
        'kirc_tcga_pan_can_atlas_2018',
        { patientId: 'TCGA-B0-5402' },
        'IDC_OHIF_MR',
        resources
    );
    assert.ok('error' in check);
    assert.match(check.error, /Patient TCGA-B0-5402/);
    assert.match(
        check.error,
        /IDC_OHIF_CT \(Computed Tomography\), IDC_SLIM \(Slide Microscopy\)/
    );
});

test('says so when the sample has no linked resources', async () => {
    const check = await checkPatientResource(
        'kirc_tcga_pan_can_atlas_2018',
        { sampleId: 'TCGA-B0-5402-01' },
        'IDC_SLIM',
        async () => []
    );
    assert.ok('error' in check);
    assert.match(check.error, /Sample TCGA-B0-5402-01/);
    assert.match(check.error, /no linked resources/);
});

test('does not block navigation when the resource lookup fails', async () => {
    const check = await checkPatientResource(
        'kirc_tcga_pan_can_atlas_2018',
        { patientId: 'TCGA-B0-5402' },
        'IDC_SLIM',
        async () => {
            throw new Error('network');
        }
    );
    assert.deepEqual(check, { displayName: 'IDC_SLIM' });
});

test('study resources keep patient- and sample-level resources that have a tab', () => {
    assert.deepEqual(
        toStudyResources([
            {
                resourceId: 'IDC_OHIF_CT',
                displayName: 'Computed Tomography',
                resourceType: 'PATIENT',
                patientCount: 221,
            },
            {
                resourceId: 'HE',
                displayName: 'H&E Slide',
                resourceType: 'SAMPLE',
                patientCount: 33,
            },
            {
                resourceId: 'STUDY_SPONSOR',
                displayName: 'Study Sponsor',
                resourceType: 'STUDY',
                patientCount: 0,
            },
            {
                resourceId: 'WSI_SAMPLE',
                displayName: 'Whole Slide Image',
                resourceType: 'SAMPLE',
                patientCount: 50,
            },
        ]),
        [
            {
                resourceId: 'IDC_OHIF_CT',
                displayName: 'Computed Tomography',
                patientCount: 221,
            },
            { resourceId: 'HE', displayName: 'H&E Slide', patientCount: 33 },
        ]
    );
});

test('finds each patient once across studies, skipping rows without one', async () => {
    const rows: Record<string, Array<{ patientId: string }>> = {
        a: [
            { patientId: 'P1' },
            { patientId: 'P1' },
            { patientId: '' },
            { patientId: 'P2' },
        ],
        b: [{ patientId: 'P1' }],
    };
    const patients = await findPatientsWithResource(
        ['a', 'b'],
        'IDC_SLIM',
        async (studyId) => rows[studyId]
    );
    assert.deepEqual(patients, [
        { studyId: 'a', patientId: 'P1' },
        { studyId: 'a', patientId: 'P2' },
        { studyId: 'b', patientId: 'P1' },
    ]);
});
