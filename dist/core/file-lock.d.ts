export declare function isLiveProcess(pid: number | undefined): boolean;
export declare function withFileLock<T>(lockPath: string, label: string, operation: () => Promise<T>): Promise<T>;
