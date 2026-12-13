import React from "react";
import { ChevronLeft, ChevronRight, Maximize2, X } from "lucide-react";
import { KnoxLogo } from "@/components/ui/KnoxLogo";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import type { TourStepDef } from "@/types/tour";
import { TOUR_STEPS } from "./tourSteps";

export type TourPeekBarProps = {
  currentStepIndex: number;
  currentStep: TourStepDef;
  totalSteps: number;
  isFirstStep: boolean;
  isLastStep: boolean;
  goToStep: (idx: number) => void;
  goToPrevStep: () => void;
  goToNextStep: () => void;
  skipTour: () => void;
  onExpand: () => void;
};

export function TourPeekBar({
  currentStepIndex,
  currentStep,
  totalSteps,
  isFirstStep,
  isLastStep,
  goToStep,
  goToPrevStep,
  goToNextStep,
  skipTour,
  onExpand,
}: TourPeekBarProps): React.ReactElement {
  return (
    <div
        role="dialog"
        aria-modal="false"
        aria-label="Welcome and Getting Started Tour (Peek Mode)"
        className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 pointer-events-auto animate-in slide-in-from-bottom-5 duration-200"
      >
        <div className="bg-card/95 border border-primary/40 shadow-2xl rounded-2xl px-5 py-3 flex items-center gap-4 text-foreground ring-1 ring-white/10 backdrop-blur-none">
          {/* Logo & Step Info */}
          <div className="flex items-center gap-2.5 pr-3 border-r border-border">
            <KnoxLogo className="h-5 w-auto" />
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="text-2xs font-mono font-bold text-primary">
                  Step {currentStepIndex + 1}/{totalSteps}
                </span>
                <span className="size-1 rounded-full bg-muted-foreground/40" />
                <span className="text-2xs font-mono text-muted-foreground uppercase">
                  #{currentStep.tabId || "dashboard"}
                </span>
              </div>
              <span
                className="text-xs font-bold text-foreground font-sans truncate max-w-[200px]"
                title={currentStep.title}
              >
                {currentStep.title}
              </span>
            </div>
          </div>

          {/* Jump Dots */}
          <div className="hidden md:flex items-center gap-1.5">
            {TOUR_STEPS.map((step, idx) => (
              <button
                key={step.id}
                type="button"
                onClick={() => goToStep(idx)}
                className={cn(
                  "size-2 rounded-full transition-all duration-200 cursor-pointer",
                  idx === currentStepIndex
                    ? "w-5 bg-primary"
                    : "bg-muted-foreground/30 hover:bg-muted-foreground/60"
                )}
                title={step.title}
                aria-label={`Jump to step ${idx + 1}`}
              />
            ))}
          </div>

          {/* Prev / Next Controls */}
          <div className="flex items-center gap-1.5">
            {!isFirstStep && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={goToPrevStep}
                className="h-8 text-xs font-medium px-2.5"
              >
                <ChevronLeft className="size-3.5 mr-0.5" />
                <span>Back</span>
              </Button>
            )}

            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={goToNextStep}
              className="h-8 text-xs font-semibold px-3"
            >
              <span>{isLastStep ? "Get Started" : "Next"}</span>
              <ChevronRight className="size-3.5 ml-0.5" />
            </Button>
          </div>

          {/* Restore / Expand Modal */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onExpand}
            className="h-8 text-2xs gap-1.5 px-2.5 border-primary/30 text-primary hover:bg-primary/10"
            title="Expand full tour view (or press 'P')"
          >
            <Maximize2 className="size-3.5" />
            <span className="hidden sm:inline">Expand Tour</span>
          </Button>

          {/* Close */}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground hover:text-foreground"
            onClick={skipTour}
            aria-label="Close tour"
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
  );
}
