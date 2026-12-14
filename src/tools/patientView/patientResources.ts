/**
 * PatientView resource tabs. Each linked resource a patient has (an MRI
 * series, a slide viewer, ...) gets its own tab, `openResource_<resourceId>`,
 * with the resource's viewer embedded in the page. The portal opens that tab
 * only when the patient or one of its samples has data for the resource;
 * otherwise the link lands on the summary tab.
 */

import type { ResourceCount, ResourceData } from 'cbioportal-ts-api-client';
import { apiClient } from '../shared/cbioportalClient.js';

// Whole-slide images, which the portal shows in its slide viewer rather than as resource tabs.
const NO_TAB_RESOURCE_IDS = new Set(['WSI_SAMPLE', 'WSI_PATIENT']);

export interface PatientResource {
    resourceId: string;
    displayName: string;
}

export interface StudyResource extends PatientResource {
    patientCount: number;
}

/**
 * A study's resources that open in a PatientView tab, from the study's
 * `resourceCounts` (patient- and sample-level resources only).
 */
export function toStudyResources(
    resourceCounts: Array<
        Pick<
            ResourceCount,
            'resourceId' | 'displayName' | 'resourceType' | 'patientCount'
        >
    >
): StudyResource[] {
    return resourceCounts
        .filter(
            (r) =>
                r.resourceType !== 'STUDY' &&
                !NO_TAB_RESOURCE_IDS.has(r.resourceId)
        )
        .map(({ resourceId, displayName, patientCount }) => ({
            resourceId,
            displayName,
            patientCount,
        }));
}

export type GetResourceRows = (
    studyId: string,
    resourceId: string
) => Promise<Array<Pick<ResourceData, 'patientId'>>>;

const defaultGetRows: GetResourceRows = (studyId, resourceId) =>
    apiClient
        .getInternalApi()
        .getAllStudyResourceDataInStudyPatientSampleUsingGET({
            studyId,
            resourceId,
            projection: 'SUMMARY',
        });

/**
 * Patients with data for the resource, study by study in the order the
 * portal lists them.
 */
export async function findPatientsWithResource(
    studyIds: string[],
    resourceId: string,
    getRows: GetResourceRows = defaultGetRows
): Promise<Array<{ studyId: string; patientId: string }>> {
    const seen = new Set<string>();
    const patients: Array<{ studyId: string; patientId: string }> = [];
    for (const studyId of studyIds) {
        for (const { patientId } of await getRows(studyId, resourceId)) {
            if (!patientId || seen.has(`${studyId}:${patientId}`)) continue;
            seen.add(`${studyId}:${patientId}`);
            patients.push({ studyId, patientId });
        }
    }
    return patients;
}

export interface CaseRef {
    patientId?: string;
    sampleId?: string;
}

export type GetPatientResources = (
    studyId: string,
    caseRef: CaseRef
) => Promise<PatientResource[]>;

export function resourceTabId(resourceId: string): string {
    return `openResource_${resourceId}`;
}

/**
 * Resources of the patient and its samples, or of the sample and its patient
 * when only a sample is given (the page's sample mode, as in buildPatientUrl).
 */
const defaultGetResources: GetPatientResources = async (studyId, caseRef) => {
    let patientId: string;
    let sampleIds: string[];
    if (caseRef.patientId) {
        patientId = caseRef.patientId;
        sampleIds = (
            await apiClient.getSamplesForPatient(studyId, patientId)
        ).map((s) => s.sampleId);
    } else {
        const sampleId = caseRef.sampleId!;
        sampleIds = [sampleId];
        patientId = (
            await apiClient
                .getRawApi()
                .getSampleInStudyUsingGET({ studyId, sampleId })
        ).patientId;
    }

    const internal = apiClient.getInternalApi();
    const data = (
        await Promise.all([
            internal.getAllResourceDataOfPatientInStudyUsingGET({
                studyId,
                patientId,
                projection: 'DETAILED',
            }),
            ...sampleIds.map((sampleId) =>
                internal.getAllResourceDataOfSampleInStudyUsingGET({
                    studyId,
                    sampleId,
                    projection: 'DETAILED',
                })
            ),
        ])
    ).flat();
    return toPatientResources(data);
};

/** One entry per resource that gets a tab, in the order the data lists them. */
export function toPatientResources(
    data: Array<Pick<ResourceData, 'resourceId' | 'resourceDefinition'>>
): PatientResource[] {
    const names = new Map<string, string>();
    for (const d of data) {
        if (
            !NO_TAB_RESOURCE_IDS.has(d.resourceId) &&
            !names.has(d.resourceId)
        ) {
            names.set(
                d.resourceId,
                d.resourceDefinition?.displayName || d.resourceId
            );
        }
    }
    return [...names].map(([resourceId, displayName]) => ({
        resourceId,
        displayName,
    }));
}

export type ResourceCheck = { displayName: string } | { error: string };

/**
 * The resource's display name when the case has data for it, or an error
 * naming the resources it does have. API failures return the ID as the name
 * so navigation is not blocked by a lookup problem.
 */
export async function checkPatientResource(
    studyId: string,
    caseRef: CaseRef,
    resourceId: string,
    getResources: GetPatientResources = defaultGetResources
): Promise<ResourceCheck> {
    let resources: PatientResource[];
    try {
        resources = await getResources(studyId, caseRef);
    } catch (error) {
        console.error('Patient resource lookup failed:', error);
        return { displayName: resourceId };
    }

    const match = resources.find((r) => r.resourceId === resourceId);
    if (match) return { displayName: match.displayName };

    const caseLabel = caseRef.patientId
        ? `Patient ${caseRef.patientId}`
        : `Sample ${caseRef.sampleId}`;
    const available = resources.length
        ? `Its resources: ${resources
              .map((r) => `${r.resourceId} (${r.displayName})`)
              .join(', ')}.`
        : 'It has no linked resources.';
    return {
        error: `${caseLabel} in ${studyId} has no "${resourceId}" resource. ${available}`,
    };
}
