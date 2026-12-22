import type { PetFrame } from "../pets/types";
import { lastTextStep } from "../core/diff";
import type { SessionRow } from "../core/sessions";
import type { ApprovalInfo } from "../core/state";
import type { SpotifyState } from "../core/spotify";

export type PetApproval = Pick<ApprovalInfo, "requestId" | "pillId" | "sessionId" | "tool" | "command" | "questions">;
export type Answers = Record<string, string | string[]>;
export type PetSession = Pick<SessionRow, "key" | "pillId" | "sessionId" | "agent" | "color" | "project" | "title"> & {
  subtitle: string;
  state: SessionRow["phase"];
  lastStep: string;
  terminalRequest: boolean;
};

export type Mood = SessionRow["phase"] | "thinking" | "approval" | "ratelimit";
export interface PetSummary {
  sessions: { key: string; state: Mood; color: string }[];
  music: { playing: boolean; trackId: string | null; accent: string | null };
  dictating: boolean;
  recording: boolean;
  growth?: number;
  error?: boolean;
  busy?: boolean;
  weather?: PetFrame["weather"];
}

export const quiet: PetSummary = {
  sessions: [], music: { playing: false, trackId: null, accent: null }, dictating: false, recording: false,
};

export interface PetSnapshot {
  summary: PetSummary;
  sessions: PetSession[];
  approval: PetApproval | null;
}

export type PetAction =
  | { kind: "terminal"; pillId: string; sessionId: string }
  | { kind: "allow" | "deny" | "answerInTerminal" | "island"; requestId: string }
  | { kind: "answer"; requestId: string; answers: Answers };

export interface PetMusic {
  spotify: SpotifyState;
  youtube: SpotifyState;
  artwork: { artUrl: string; dataUrl: string } | null;
}

function mood({ phase, task, terminalRequest }: SessionRow, pending: ApprovalInfo | null): Mood {
  if (phase === "asking") return pending?.questions ? "asking" : "approval";
  if (terminalRequest) return "approval";
  if (task?.state === "question") return "asking";
  if (task?.state === "ratelimit") return "ratelimit";
  if (phase === "working" && task?.state === "thinking") return "thinking";
  return phase;
}

export function snapshot(rows: SessionRow[], pending: ApprovalInfo | null,
  music = quiet.music, audio: Pick<PetSummary, "dictating" | "recording"> = quiet): PetSnapshot {
  const summary = {
    sessions: rows.map((row) => ({ key: row.key, color: row.color, state: mood(row, pending) })),
    music, dictating: audio.dictating, recording: audio.recording,
  };
  const sessions = rows.map(({ key, pillId, sessionId, agent, color, project, title, line, phase, task, terminalRequest }) => ({
    key, pillId, sessionId, agent, color, project, title, subtitle: line, state: phase,
    lastStep: lastTextStep(task?.steps ?? []) ?? "", terminalRequest: !!terminalRequest,
  }));
  if (!pending) return { sessions, summary, approval: null };
  const { requestId, pillId, sessionId, tool, command, questions } = pending;
  return { sessions, summary, approval: { requestId, pillId, sessionId, tool, command, questions } };
}
