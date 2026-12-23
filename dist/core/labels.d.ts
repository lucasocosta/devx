export declare const statusLabels: {
    completed: string;
    blocked: string;
    failed: string;
    aborted: string;
    running: string;
    awaiting_approval: string;
    idle: string;
    passed: string;
    skipped: string;
    pending: string;
};
export declare const decisionLabels: {
    approve: string;
    skip: string;
    revise: string;
    abort: string;
};
export declare const optionalDecisionLabels: {
    approve: string;
    skip: string;
    revise: string;
    abort: string;
};
export declare const complexityLabels: {
    simple: string;
    standard: string;
    complex: string;
};
export declare function triggerLabel(trigger: string): string;
