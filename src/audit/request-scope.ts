export type ReviewRequestScope = {
    partitioned: boolean;
    /** Set only for a planned context partition whose siblings cover the remaining source bytes. */
    contextPartition?: boolean;
};
