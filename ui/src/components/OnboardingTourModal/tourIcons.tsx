import React from "react";
import {
  Zap,
  GitBranch,
  ShieldCheck,
  LayoutDashboard,
  Activity,
  FolderGit2,
  Orbit,
  Atom,
  Network,
  Search,
  Layers,
  FileInput,
  Cpu,
  ShieldAlert,
  Clock,
  PlugZap,
  Sparkles,
  BookOpen,
  Terminal,
  Keyboard,
  CheckCircle2,
} from "lucide-react";

export function renderTourIcon(name: string, className?: string): React.ReactNode {
  switch (name) {
      case "Zap":
        return <Zap className={className} />;
      case "GitBranch":
        return <GitBranch className={className} />;
      case "ShieldCheck":
        return <ShieldCheck className={className} />;
      case "LayoutDashboard":
        return <LayoutDashboard className={className} />;
      case "Activity":
        return <Activity className={className} />;
      case "FolderGit2":
        return <FolderGit2 className={className} />;
      case "Orbit":
        return <Orbit className={className} />;
      case "Atom":
        return <Atom className={className} />;
      case "Network":
        return <Network className={className} />;
      case "Search":
        return <Search className={className} />;
      case "Filter":
        return <Search className={className} />;
      case "Layers":
        return <Layers className={className} />;
      case "FileInput":
        return <FileInput className={className} />;
      case "Cpu":
        return <Cpu className={className} />;
      case "ShieldAlert":
        return <ShieldAlert className={className} />;
      case "Clock":
        return <Clock className={className} />;
      case "PlugZap":
        return <PlugZap className={className} />;
      case "Sparkles":
        return <Sparkles className={className} />;
      case "BookOpen":
        return <BookOpen className={className} />;
      case "Terminal":
        return <Terminal className={className} />;
      case "Keyboard":
        return <Keyboard className={className} />;
      default:
        return <CheckCircle2 className={className} />;
  }
}
