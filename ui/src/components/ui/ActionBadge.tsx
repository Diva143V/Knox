import React from "react";
import { cn } from "@/lib/cn";
import { isOpenQuestionActionType } from "@/types/domain";

interface ActionBadgeProps {
  type: string;
  className?: string;
}

/**
 * Action type as a mono micro label rather than a filled chip. Only an open
 * doubt carries colour, because that is the one type with unfinished state.
 */
export const ActionBadge: React.FC<ActionBadgeProps> = ({
  type,
  className = "",
}) => {
  const isOpenQuestion = isOpenQuestionActionType(type);

  return (
    <span
      className={cn(
        "inline-flex items-center font-mono text-3xs uppercase tracking-[0.06em]",
        isOpenQuestion ? "text-warning" : "text-muted-foreground",
        className
      )}
    >
      {type}
    </span>
  );
};
