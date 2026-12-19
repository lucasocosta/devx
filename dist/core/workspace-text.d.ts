export declare function normalizeContextPath(raw: string): string | undefined;
export declare function readWorkspaceText(root: string, relative: string, limit: number): Promise<{
    text: string;
    canonical: string;
}>;
