export type IngestMode = "files" | "paste" | "detect";

export interface QueuedFile {
  name: string;
  path: string;
  sizeStr?: string;
  agentLabel: string;
}
