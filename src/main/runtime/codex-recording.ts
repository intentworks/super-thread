import { TerminalFrameDecoder } from "./terminal-frame";
import { z } from "zod";
import type { DeviceConnection } from "../../shared/domain";
import { TerminalScripts } from "./terminal-scripts";

export const CODEX_FRAME_PREFIX = "\x1b]777;superthread-codex;";
const eventSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{48}$/),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  event: z.enum(["SessionStart", "UserPromptSubmit", "SessionTitle", "LaunchEnd", "Activity"]),
  activity: z.object({
    state: z.enum(["unknown", "idle", "working", "approval", "input", "completed", "failed", "interrupted"]),
    turnId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).optional()
  }).strict().optional(),
  runId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  cwd: z.string().max(8192),
  title: z.string().max(8192).optional()
}).strict().refine(v => (v.event === "Activity") === !!v.activity && (!v.activity || !!v.runId))
  .refine((value) => value.event === "SessionTitle" || (value.title?.length ?? 0) <= 320);
export type CodexRecordingEvent = Omit<z.infer<typeof eventSchema>, "token"> & { terminalId: string };

export interface CodexDeviceInstaller {
  installRecording(connection: DeviceConnection): Promise<string>;
  installPlanningSkill(connection: DeviceConnection): Promise<void>;
}
export class DeviceCodexInstaller implements CodexDeviceInstaller {
  private readonly scripts: TerminalScripts;
  constructor(planningSkill?: string) { this.scripts = new TerminalScripts(planningSkill); }

  installRecording(connection: DeviceConnection): Promise<string> { return this.scripts.installRecording(connection); }
  installPlanningSkill(connection: DeviceConnection): Promise<void> { return this.scripts.installPlanningSkill(connection); }
}

export class CodexRecordingDecoder extends TerminalFrameDecoder {
  constructor(token: string, emit: (event: Omit<CodexRecordingEvent, "terminalId">) => void) {
    super(CODEX_FRAME_PREFIX, data => {
      const result = eventSchema.safeParse(data);
      if (result.success && result.data.token === token) {
        const { token: _token, ...event } = result.data;
        emit(event);
      }
    });
  }
}
