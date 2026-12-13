import React from "react";
import { cn } from "@/lib/cn";

export const ActionDetailSection: React.FC<{
  title: string;
  icon?: React.ReactNode;
  trailing?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ title, icon, trailing, children, className }) => (
  <section className={cn("space-y-2", className)}>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-overline flex items-center gap-1.5">
        {icon}
        <span>{title}</span>
      </h3>
      {trailing}
    </div>
    {children}
  </section>
);
