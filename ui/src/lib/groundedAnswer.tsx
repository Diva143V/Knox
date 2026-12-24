import React from "react";

export function renderGroundedAnswerText(
  text: string,
  onCitationClick: (actionId: string) => void
): React.ReactNode[] {
  const parts = text.split(/(\[(?:ref|act):[a-zA-Z0-9_\-]+\]|\[act-[a-zA-Z0-9_\-]+\])/g);
  return parts.map((part, i) => {
    const match = part.match(/\[(?:(?:ref|act):([a-zA-Z0-9_\-]+)|(act-[a-zA-Z0-9_\-]+))\]/);
    if (match) {
      const id = match[1] ?? match[2];
      return (
        <button
          key={i}
          type="button"
          onClick={() => onCitationClick(id)}
          className="inline-flex items-center font-mono text-2xs text-primary bg-primary/10 hover:bg-primary/20 px-1 py-0.5 rounded mx-0.5 cursor-pointer border border-primary/30 font-semibold align-baseline"
        >
          {part}
        </button>
      );
    }
    return part;
  });
}
