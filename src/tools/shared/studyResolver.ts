/**
 * Study identification and validation resolver.
 *
 * This module provides functionality to search for cancer studies by keywords
 * and validate study IDs against the cBioPortal API. It enables flexible study
 * identification through either exact IDs or fuzzy keyword matching across
 * study metadata (name, description, cancer type).
 *
 * @remarks
 * Key exports:
 * - `StudyResolver`: Class with search, validation, and retrieval methods
 * - `studyResolver`: Singleton instance for convenient access
 * - `ResolvedStudy`: Interface for study metadata
 *
 * Methods:
 * - `search(keywords)`: Find studies matching any keyword in metadata
 * - `validate(studyId)`: Check if a study ID exists
 * - `getById(studyId)`: Retrieve complete study details
 *
 * Search behavior:
 * Keywords are matched case-insensitively against studyId, name, description,
 * cancer type and the names of the study's linked resources (e.g. "Magnetic
 * Resonance"). A study matches if every keyword appears in some field.
 *
 * @packageDocumentation
 */

import type { CancerStudy } from 'cbioportal-ts-api-client';
import { apiClient } from './cbioportalClient.js';
import { PortalAuthError } from './portalAuth.js';
import {
    toStudyResources,
    type StudyResource,
} from '../patientView/patientResources.js';

export interface ResolvedStudy {
    studyId: string;
    name: string;
    description?: string;
    cancerType?: string;
    allSampleCount?: number;
    // Undefined when the portal doesn't report resourceCounts.
    resources?: StudyResource[];
}

function toResolvedStudy(study: CancerStudy): ResolvedStudy {
    return {
        studyId: study.studyId,
        name: study.name,
        description: study.description,
        cancerType: study.cancerType?.name,
        allSampleCount: study.allSampleCount,
        resources: study.resourceCounts
            ? toStudyResources(study.resourceCounts)
            : undefined,
    };
}

/** The lowercased text keywords are matched against. */
export function studySearchText(study: ResolvedStudy): string {
    return [
        study.studyId,
        study.name,
        study.description,
        study.cancerType,
        ...(study.resources ?? []).map((r) => r.displayName),
    ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
}

export class StudyResolver {
    /**
     * Search for studies by keywords
     * Returns studies where ALL keywords match studyId, name, description,
     * cancer type, or a linked resource name
     */
    async search(keywords: string[]): Promise<ResolvedStudy[]> {
        const allStudies = (await apiClient.getAllStudies()).map(
            toResolvedStudy
        );
        return allStudies.filter((study) => {
            const searchText = studySearchText(study);
            return keywords.every((kw) =>
                searchText.includes(kw.toLowerCase())
            );
        });
    }

    /**
     * Validate if a study ID exists
     */
    async validate(studyId: string): Promise<boolean> {
        try {
            await apiClient.getStudy(studyId);
            return true;
        } catch (error) {
            if (error instanceof PortalAuthError) throw error;
            return false;
        }
    }

    /**
     * Get study details by ID
     */
    async getById(studyId: string): Promise<ResolvedStudy> {
        return toResolvedStudy(await apiClient.getStudy(studyId));
    }
}

export const studyResolver = new StudyResolver();
