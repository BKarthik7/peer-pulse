import { createContext, useContext } from 'react';
import type { InstitutionView, LoginSessionView } from '@peer-pulse/contracts';
import type { TenantApi } from './tenant-api';

export interface WorkspaceState {
  institution: InstitutionView;
  login: LoginSessionView;
  api: TenantApi;
}
export const WorkspaceContext = createContext<WorkspaceState | undefined>(undefined);
export function useWorkspace(): WorkspaceState {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('Workspace context is required');
  return value;
}
export const roleName = (role: string) =>
  ({ admin: 'Administrator', lab_instructor: 'Lab instructor', teacher: 'Teacher', peer: 'Peer' })[
    role
  ] ?? role;
