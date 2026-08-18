import { z } from "zod";

// ---------- Chat ----------
export const ChannelSchema = z.object({
  id: z.number(), name: z.string(), kind: z.enum(["team", "direct"]), created_at: z.number(),
});
export const MessageSchema = z.object({
  id: z.number(), channel_id: z.number(), author_id: z.number(),
  body: z.string(), thread_root_id: z.number().nullable(),
  mentions: z.array(z.string()), created_at: z.number(),
});
export const CreateChannelInput = z.object({ name: z.string().min(1), kind: z.enum(["team", "direct"]).default("team") });
export const CreateMessageInput = z.object({
  channelId: z.number(), body: z.string().min(1), threadRootId: z.number().optional(),
});

// ---------- Ideas ----------
export const IdeaSchema = z.object({
  id: z.number(), title: z.string(), description: z.string(),
  submitted_by: z.number().nullable(), status: z.string(), created_at: z.number(),
});
export const CreateIdeaInput = z.object({ title: z.string().min(1), description: z.string().optional(), submittedBy: z.number().optional() });

// ---------- Projects ----------
export const ProjectSchema = z.object({
  id: z.number(), name: z.string(), description: z.string(),
  status: z.string(), owner_id: z.number().nullable(), idea_id: z.number().nullable(),
  git_host: z.string().nullable(), git_repo: z.string().nullable(),
  repo_url: z.string().nullable().optional(),
  deployable: z.boolean(),
  created_at: z.number(), updated_at: z.number(),
});
export const IssueSchema = z.object({
  id: z.number(), project_id: z.number().nullable(), title: z.string(), description: z.string(),
  status: z.enum(["todo", "in_progress", "review", "deploy", "done"]), priority: z.enum(["low", "medium", "high", "urgent"]),
  assignee_id: z.number().nullable(), labels: z.array(z.string()), due_date: z.number().nullable(),
  created_at: z.number(), updated_at: z.number(),
});
export const CreateIssueInput = z.object({
  projectId: z.number().optional(), title: z.string().min(1), description: z.string().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  assigneeId: z.number().optional(),
  labels: z.array(z.string()).optional(), dueDate: z.number().optional(),
});
export const UpdateIssueInput = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  status: z.enum(["todo", "in_progress", "review", "deploy", "done"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  assigneeId: z.number().optional(),
  labels: z.array(z.string()).optional(), dueDate: z.number().nullable().optional(),
});
export const ReorderIssuesInput = z.object({
  status: z.enum(["todo", "in_progress", "review", "deploy", "done"]),
  orderedIds: z.array(z.number()).min(1),
});
export const CreateProjectInput = z.object({
  name: z.string().min(1), description: z.string().optional(),
  ownerId: z.number().optional(), ideaId: z.number().optional(),
  gitHost: z.string().optional(), gitRepo: z.string().optional(),
  deployable: z.boolean().optional(),
});
export const UpdateProjectInput = z.object({
  name: z.string().min(1).optional(), description: z.string().optional(),
  ownerId: z.number().nullable().optional(), ideaId: z.number().nullable().optional(),
  gitHost: z.string().nullable().optional(), gitRepo: z.string().nullable().optional(),
  deployable: z.boolean().optional(),
});

export type ChannelDto = z.infer<typeof ChannelSchema>;
export type MessageDto = z.infer<typeof MessageSchema>;
export type IdeaDto = z.infer<typeof IdeaSchema>;
export type ProjectDto = z.infer<typeof ProjectSchema>;
export type IssueDto = z.infer<typeof IssueSchema>;

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message.created"), message: MessageSchema, author: z.string() }),
  z.object({ type: z.literal("channel.created"), channel: ChannelSchema }),
]);
export type ChatEventDto = z.infer<typeof ChatEventSchema>;