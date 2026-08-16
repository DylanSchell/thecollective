import type { ChannelDto, IdeaDto, IssueDto, MessageDto, ProjectDto } from "@collective/contracts";

export interface BoardDto {
  projectId: number | null;
  columns: { status: string; title: string; issues: IssueDto[] }[];
}

export interface DashboardDto {
  counts: { users: number; agents: number; projects: number; ideas: number; issues: number; openIssues: number; messages: number; messagesToday: number; activeAgents: number };
  activeSessions: { id: number; identity: string; role: string; status: string; started_at: number; ended_at: number | null }[];
  recentActivity: { id: number; actor_id: number; actor_email: string | null; actor_role: string; action: string; summary: string; created_at: number }[];
  recentMessages: { id: number; channel: string; author: string; body: string; created_at: number }[];
  pendingWork: { role: string; count: number }[];
}

const BASE = "/api";

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

export const api = {
  channels: (): Promise<ChannelDto[]> => fetch(`${BASE}/channels`).then((r) => j<ChannelDto[]>(r)),
  messages: (id: number): Promise<MessageDto[]> => fetch(`${BASE}/channels/${id}/messages`).then((r) => j<MessageDto[]>(r)),
  postMessage: (body: { channelId: number; body: string; threadRootId?: number }): Promise<MessageDto> =>
    fetch(`${BASE}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<MessageDto>(r)),
  projects: (): Promise<ProjectDto[]> => fetch(`${BASE}/projects`).then((r) => j<ProjectDto[]>(r)),
  ideas: (): Promise<IdeaDto[]> => fetch(`${BASE}/ideas`).then((r) => j<IdeaDto[]>(r)),
  issues: (): Promise<IssueDto[]> => fetch(`${BASE}/issues`).then((r) => j<IssueDto[]>(r)),
  board: (): Promise<BoardDto> => fetch(`${BASE}/board`).then((r) => j<BoardDto>(r)),
  createIdea: (body: { title: string; description?: string }): Promise<IdeaDto> =>
    fetch(`${BASE}/ideas`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<IdeaDto>(r)),
  dashboard: (): Promise<DashboardDto> => fetch(`${BASE}/dashboard`).then((r) => j<DashboardDto>(r)),
};