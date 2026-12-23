export interface ExternalIssue {
    id: string;
    source: "jira" | "gitlab" | "custom";
    title: string;
    description: string;
    labels: string[];
    url?: string;
}
export interface PublishResultInput {
    issueId?: string;
    workflowId: string;
    summary: string;
    status: "completed" | "blocked" | "failed" | "aborted";
    artifacts: Record<string, string>;
}
/**
 * Modular extension interface for future issue-tracker and SCM integrations
 * (e.g., Jira tickets and GitLab issues/merge requests).
 */
export interface IntegrationProvider {
    readonly name: string;
    fetchIssue?(issueId: string): Promise<ExternalIssue>;
    publishWorkflowSummary?(input: PublishResultInput): Promise<void>;
}
