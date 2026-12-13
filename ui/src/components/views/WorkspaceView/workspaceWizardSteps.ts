import type { WizardStep } from "./types";

export function buildWizardSteps(input: {
  workspacePath: string;
  knoxMdContent: string | null;
  hookInstalled: boolean;
}) {
  const { workspacePath, knoxMdContent, hookInstalled } = input;
  return [
    { num: 1 as WizardStep, title: "Select path", desc: "Target codebase directory", isComplete: workspacePath.trim().length > 0 },
    { num: 2 as WizardStep, title: "Initialize", desc: "Generate knox.md & register", isComplete: knoxMdContent !== null },
    { num: 3 as WizardStep, title: "Git hook", desc: "Install pre-commit hook", isComplete: hookInstalled },
    { num: 4 as WizardStep, title: "Verify", desc: "Review knox.md", isComplete: knoxMdContent !== null && hookInstalled },
  ];
}
