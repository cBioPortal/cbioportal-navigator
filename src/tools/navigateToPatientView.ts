/**
 * MCP tool for navigating to cBioPortal PatientView.
 *
 * PatientView displays comprehensive data for individual patients or samples,
 * including clinical timeline, genomic alterations, pathways, tissue images,
 * and treatment information. This tool constructs URLs to navigate to specific
 * patients with optional tab selection and cohort navigation support.
 *
 * @remarks
 * Key exports:
 * - `navigateToPatientViewTool`: Tool definition with schema and documentation
 * - `handleNavigateToPatientView()`: MCP tool handler
 * - `navigateToPatientView()`: Core navigation logic
 *
 * Features:
 * - Requires studyId and either patientId or sampleId
 * - Supports tabs: summary, clinicalData, pathways
 * - resourceId opens a linked resource's tab (its embedded viewer): for the
 *   given patient/sample after checking its resource data, or for the first
 *   patients that have the resource when no case is given
 * - Navigation IDs (navIds) for browsing through patient cohorts
 *
 * Architecture:
 * Uses studyResolver for study validation and buildPatientUrl for URL
 * construction. Returns success response with URL and metadata, or error
 * response for validation failures.
 *
 * @packageDocumentation
 */

import { z } from 'zod';
import { studyResolver } from './shared/studyResolver.js';
import { buildPatientUrl } from './patientView/buildPatientUrl.js';
import { apiClient } from './shared/cbioportalClient.js';
import { buildStudyUrl } from './studyView/buildStudyUrl.js';
import {
    createNavigationResponse,
    createErrorResponse,
} from './shared/responses.js';
import type { ToolResponse } from './shared/types.js';
import { loadPrompt } from './shared/promptLoader.js';
import {
    getPatientViewPageDescription,
    getPatientViewResourceDescription,
} from './shared/pageDescriptions.js';
import {
    checkPatientResource,
    findPatientsWithResource,
    resourceTabId,
} from './patientView/patientResources.js';
import type { ResolvedStudy } from './shared/studyResolver.js';

// Most patients a PatientView link carries for cohort navigation (navCaseIds).
const PATIENT_NAV_LIMIT = 20;

/**
 * Tool definition schema (without description, which is loaded at startup)
 */
const inputSchema = {
    studyIds: z
        .array(z.string())
        .min(1)
        .describe(
            'Array of validated study IDs (e.g., ["luad_tcga"] or ["luad_tcga", "brca_tcga"]). These should be pre-resolved by route_to_target_page tool. A separate URL will be generated for each study.'
        ),
    patientId: z.string().optional().describe('Patient/case identifier'),
    sampleId: z.string().optional().describe('Sample identifier'),
    tab: z
        .enum(['summary', 'clinicalData', 'pathways'])
        .optional()
        .default('summary')
        .describe('Specific tab to navigate to'),
    resourceId: z
        .string()
        .optional()
        .describe(
            'Exact ID of a linked resource (e.g. "IDC_OHIF_MR", from the router\'s resources metadata) to open in its own tab, with the resource\'s viewer embedded in PatientView. Takes the place of tab. With patientId or sampleId, opens that case; without them, opens the first patient that has the resource, with up to 20 such patients to step through.'
        ),
    navIds: z
        .array(
            z.object({
                patientId: z.string(),
                studyId: z.string(),
            })
        )
        .optional()
        .describe('Navigation IDs for cohort browsing'),
    studyViewFilter: z
        .record(z.string(), z.any())
        .optional()
        .describe(
            'StudyViewFilter object to navigate a filtered patient cohort. When provided, fetches all matching patients and opens the first one with full cohort navigation (navCaseIds). patientId and sampleId are not required when this is provided. Same format as navigate_to_study_view filterJson.'
        ),
};

/**
 * Factory function for MCP registration (call after initPrompts)
 */
export function createNavigateToPatientViewTool() {
    return {
        name: 'navigate_to_patient_view',
        title: 'Navigate to PatientView',
        description: loadPrompt('navigator/navigate-to-patient-view'),
        inputSchema,
    };
}

// Infer type from Zod schema
type NavigateToPatientViewInput = {
    studyIds: z.infer<typeof inputSchema.studyIds>;
    patientId?: z.infer<typeof inputSchema.patientId>;
    sampleId?: z.infer<typeof inputSchema.sampleId>;
    tab?: z.infer<typeof inputSchema.tab>;
    resourceId?: z.infer<typeof inputSchema.resourceId>;
    navIds?: z.infer<typeof inputSchema.navIds>;
    studyViewFilter?: z.infer<typeof inputSchema.studyViewFilter>;
};

/**
 * Tool handler for MCP
 */
export async function handleNavigateToPatientView(
    input: NavigateToPatientViewInput
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
    try {
        const result = await navigateToPatientView(input);
        return {
            content: [
                {
                    type: 'text' as const,
                    text: JSON.stringify(result),
                },
            ],
        };
    } catch (error) {
        const errorResponse = createErrorResponse(
            error instanceof Error ? error.message : 'Unknown error occurred',
            error
        );
        return {
            content: [
                {
                    type: 'text' as const,
                    text: JSON.stringify(errorResponse),
                },
            ],
        };
    }
}

/**
 * Main navigation logic for PatientView
 */
async function navigateToPatientView(
    params: NavigateToPatientViewInput
): Promise<ToolResponse> {
    const { studyIds } = params;

    // Get study details for metadata (used in both paths)
    const studyDetails = await Promise.all(
        studyIds.map((id) => studyResolver.getById(id))
    );

    // Filter path: fetch patients from filter → build cohort navigation URL
    if (params.studyViewFilter) {
        if (params.resourceId) {
            return createErrorResponse(
                'resourceId is not used with studyViewFilter: pass it alone to open patients that have the resource, or with patientId or sampleId'
            );
        }
        const filter = { ...params.studyViewFilter, studyIds };
        const samples = await apiClient.fetchFilteredSamples(filter);

        if (samples.length === 0) {
            return createErrorResponse(
                'No samples match the provided studyViewFilter'
            );
        }

        // Deduplicate to unique patients preserving order
        const seen = new Set<string>();
        const patients: Array<{ patientId: string; studyId: string }> = [];
        for (const s of samples) {
            const key = `${s.studyId}:${s.patientId}`;
            if (!seen.has(key)) {
                seen.add(key);
                patients.push({ patientId: s.patientId, studyId: s.studyId });
            }
        }

        // Large cohort: fall back to StudyView with filter applied
        if (patients.length > PATIENT_NAV_LIMIT) {
            const studyViewUrl = buildStudyUrl({
                studyIds,
                filterJson: params.studyViewFilter,
            });

            return createNavigationResponse(studyViewUrl, {
                studyIds,
                studies: studyDetails.map((s) => ({
                    studyId: s.studyId,
                    name: s.name,
                })),
                filteredPatientCount: patients.length,
                fallback: true,
                fallbackReason: `${patients.length} patients exceed the direct navigation limit (${PATIENT_NAV_LIMIT}). Showing StudyView with filter applied instead.`,
                instructions: `Click "View selected cases" in StudyView to open PatientView with full cohort navigation.`,
            });
        }

        // Small cohort: direct PatientView URL with navCaseIds
        const first = patients[0];
        const url = buildPatientUrl({
            studyId: first.studyId,
            caseId: first.patientId,
            tab: params.tab,
            navIds: patients,
        });

        return createNavigationResponse(url, {
            studyIds,
            studies: studyDetails.map((s) => ({
                studyId: s.studyId,
                name: s.name,
            })),
            filteredPatientCount: patients.length,
            firstPatientId: first.patientId,
            firstStudyId: first.studyId,
            tab: params.tab,
            ...(getPatientViewPageDescription(params.tab) && {
                pageDescription: getPatientViewPageDescription(params.tab),
            }),
        });
    }

    if (params.resourceId && !params.patientId && !params.sampleId) {
        return openResourceOfAnyPatient(
            params.resourceId,
            studyIds,
            studyDetails
        );
    }

    // Default path: navigate to a specific known patient/sample
    if (!params.patientId && !params.sampleId) {
        return createErrorResponse(
            'Either patientId, sampleId, resourceId, or studyViewFilter must be provided'
        );
    }

    let tab: string | undefined = params.tab;
    let resourceName: string | undefined;
    if (params.resourceId) {
        for (const studyId of studyIds) {
            const check = await checkPatientResource(
                studyId,
                { patientId: params.patientId, sampleId: params.sampleId },
                params.resourceId
            );
            if ('error' in check) return createErrorResponse(check.error);
            resourceName = check.displayName;
        }
        tab = resourceTabId(params.resourceId);
    }

    // Build URLs for each study
    const patientUrls = studyIds.map((studyId) => {
        const url = buildPatientUrl({
            studyId,
            caseId: params.patientId,
            sampleId: params.sampleId,
            tab,
            navIds: params.navIds as
                | Array<{ patientId: string; studyId: string }>
                | undefined,
        });
        return { studyId, url };
    });

    const primaryUrl = patientUrls[0].url;
    const pageDescription = resourceName
        ? getPatientViewResourceDescription(resourceName)
        : getPatientViewPageDescription(tab);

    return createNavigationResponse(primaryUrl, {
        patientUrls: patientUrls.map((item, index) => ({
            studyId: item.studyId,
            studyName: studyDetails[index].name,
            url: item.url,
        })),
        patientId: params.patientId,
        sampleId: params.sampleId,
        tab,
        ...(resourceName && {
            resourceId: params.resourceId,
            resourceName,
        }),
        hasMultipleUrls: studyIds.length > 1,
        ...(pageDescription && { pageDescription }),
    });
}

/**
 * Opens the resource's tab for the first patient that has it, with up to
 * PATIENT_NAV_LIMIT such patients for cohort navigation. Studies whose
 * resourceCounts don't list the resource are skipped, unless the portal
 * doesn't report resourceCounts at all.
 */
async function openResourceOfAnyPatient(
    resourceId: string,
    studyIds: string[],
    studyDetails: ResolvedStudy[]
): Promise<ToolResponse> {
    const candidates = studyDetails.filter(
        (s) =>
            !s.resources || s.resources.some((r) => r.resourceId === resourceId)
    );
    const patients = candidates.length
        ? await findPatientsWithResource(
              candidates.map((s) => s.studyId),
              resourceId
          )
        : [];

    if (patients.length === 0) {
        const available = studyDetails
            .map(
                (s) =>
                    `${s.studyId}: ${
                        s.resources?.length
                            ? s.resources
                                  .map(
                                      (r) =>
                                          `${r.resourceId} (${r.displayName})`
                                  )
                                  .join(', ')
                            : 'none'
                    }`
            )
            .join('; ');
        return createErrorResponse(
            `No patient has a "${resourceId}" resource in ${studyIds.join(', ')}. Resources that open in PatientView: ${available}.`
        );
    }

    const navIds = patients.slice(0, PATIENT_NAV_LIMIT);
    const first = navIds[0];
    const resourceName =
        studyDetails
            .flatMap((s) => s.resources ?? [])
            .find((r) => r.resourceId === resourceId)?.displayName ??
        resourceId;
    const url = buildPatientUrl({
        studyId: first.studyId,
        caseId: first.patientId,
        tab: resourceTabId(resourceId),
        navIds,
    });

    return createNavigationResponse(url, {
        studyIds,
        studies: studyDetails.map((s) => ({
            studyId: s.studyId,
            name: s.name,
        })),
        firstPatientId: first.patientId,
        firstStudyId: first.studyId,
        tab: resourceTabId(resourceId),
        resourceId,
        resourceName,
        patientsWithResource: patients.length,
        navigablePatientCount: navIds.length,
        pageDescription: getPatientViewResourceDescription(resourceName),
    });
}
