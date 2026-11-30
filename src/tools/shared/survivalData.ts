/**
 * Survival-tab availability. The portal draws Kaplan-Meier curves only from
 * paired {PREFIX}_STATUS + {PREFIX}_MONTHS clinical attributes (OS_STATUS +
 * OS_MONTHS, PFS_STATUS + PFS_MONTHS, ...). A study without such a pair shows
 * no survival plot, so a survival link for it is a dead end.
 */

import { studyViewDataClient } from '../studyView/studyViewDataClient.js';

export function hasSurvivalAttributePair(
    clinicalAttributeIds: string[]
): boolean {
    const statusPrefixes = new Set(
        clinicalAttributeIds
            .filter((id) => id.endsWith('_STATUS'))
            .map((id) => id.slice(0, -'_STATUS'.length))
    );
    return clinicalAttributeIds.some(
        (id) =>
            id.endsWith('_MONTHS') &&
            statusPrefixes.has(id.slice(0, -'_MONTHS'.length))
    );
}

export type GetClinicalAttributeIds = (studyIds: string[]) => Promise<string[]>;

const defaultGetIds: GetClinicalAttributeIds = async (studyIds) =>
    (await studyViewDataClient.getClinicalAttributes(studyIds)).map(
        (a) => a.clinicalAttributeId
    );

/**
 * Returns an error message when none of the studies can show survival curves,
 * or null when at least one can. API failures return null so navigation is
 * not blocked by a lookup problem.
 */
export async function checkSurvivalData(
    studyIds: string[],
    getIds: GetClinicalAttributeIds = defaultGetIds
): Promise<string | null> {
    let ids: string[];
    try {
        ids = await getIds(studyIds);
    } catch (error) {
        console.error('Survival attribute lookup failed:', error);
        return null;
    }
    if (hasSurvivalAttributePair(ids)) return null;
    const timeOrStatus = ids.filter(
        (id) =>
            id.endsWith('_MONTHS') ||
            id.endsWith('_STATUS') ||
            id.endsWith('_DAYS')
    );
    return (
        `No survival data for ${studyIds.join(', ')}: the portal needs a ` +
        `paired <PREFIX>_STATUS and <PREFIX>_MONTHS clinical attribute to draw ` +
        `Kaplan-Meier curves, and none exists` +
        (timeOrStatus.length > 0
            ? ` (unpaired attributes: ${timeOrStatus.join(', ')})`
            : '') +
        `. No survival link was built. Tell the user a KM plot is not ` +
        `available for this study in cBioPortal; offer another tab or a study ` +
        `whose availableComparisonTabs include "survival".`
    );
}
