export declare class FileMembershipProvider {
  constructor(options: { path?: string; members?: Record<string, unknown> });
  isMember(callerId: string, workspaceId: string): boolean;
  getRole(callerId: string, workspaceId: string): string | null;
  getWorkspaces(callerId: string): string[];
  hasCaller(callerId: string): boolean;
  snapshot(): Record<string, string[]>;
  grant(callerId: string, workspaceId: string, role: string): void;
  revoke(callerId: string, workspaceId: string): void;
}

export declare const KNOWN_ROLES: Record<string, number>;
