export function detectAgentFormat(path: string | null): {
  agent: string;
  label: string;
  variant: "default" | "secondary" | "outline" | "plan";
} {
  if (!path) return { agent: "unknown", label: "No file selected", variant: "secondary" };
  const lower = path.toLowerCase();
  if (lower.includes("antigravity")) {
    return { agent: "antigravity", label: "Antigravity JSONL", variant: "default" };
  }
  if (lower.includes("claude")) {
    return { agent: "claude", label: "Claude Code / Desktop", variant: "plan" };
  }
  if (lower.includes("cursor") || lower.includes("composer")) {
    return { agent: "cursor", label: "Cursor Composer", variant: "default" };
  }
  if (lower.includes("chatgpt") || lower.includes("openai") || lower.includes("conversations")) {
    return { agent: "chatgpt", label: "ChatGPT / OpenAI", variant: "outline" };
  }
  if (lower.endsWith(".git") || lower.includes("git")) {
    return { agent: "git", label: "Git Commit History", variant: "secondary" };
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt")) {
    return { agent: "markdown", label: "Markdown / Plain Text Chat", variant: "secondary" };
  }
  if (lower.endsWith(".jsonl")) {
    return { agent: "jsonl", label: "Universal JSONL Log", variant: "default" };
  }
  if (lower.endsWith(".json")) {
    return { agent: "json", label: "Universal JSON Log", variant: "outline" };
  }
  return { agent: "generic", label: "Generic Transcript", variant: "secondary" };
}
