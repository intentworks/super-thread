import { randomUUID } from "node:crypto";
import type { AppSnapshot, Device, DeviceConnection, Project, Workspace, WorkThread } from "../../shared/domain";

/** Updates run against the latest serialized draft, including checks after device I/O. */
export interface RecordStore {
  snapshot(): AppSnapshot;
  exclusive?<T>(operation: () => Promise<T>): Promise<T>;
  update(mutator: (draft: AppSnapshot) => void): Promise<AppSnapshot>;
}

export const canonicalName = (name: string): string => name.trim().toLowerCase();
export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
export const id = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;
export const now = (): string => new Date().toISOString();

export function requireProject(snapshot: AppSnapshot, projectId: string): Project {
  const value = snapshot.projects.find((item) => item.id === projectId);
  if (!value) throw new Error("Project not found");
  return value;
}

export function requireDevice(snapshot: AppSnapshot, deviceId: string): Device {
  const value = snapshot.devices.find((item) => item.id === deviceId);
  if (!value) throw new Error("Device not found");
  return value;
}

export function requireConnection(snapshot: AppSnapshot, deviceId: string): DeviceConnection {
  const value = snapshot.connections.find((item) => item.deviceId === deviceId);
  if (!value) throw new Error("Device connection is not configured");
  return value;
}

export function requireWorkThread(snapshot: AppSnapshot, workThreadId: string): WorkThread {
  const value = snapshot.workThreads.find((item) => item.id === workThreadId);
  if (!value) throw new Error("Work thread not found");
  return value;
}

export function requireWorkspace(snapshot: AppSnapshot, workspaceId: string): Workspace {
  const value = snapshot.workspaces.find((item) => item.id === workspaceId);
  if (!value) throw new Error("Workspace not found");
  return value;
}
