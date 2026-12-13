import React, { useState } from "react";
import { ChevronLeft, ChevronRight, Eye, X } from "lucide-react";
import { KnoxLogo } from "@/components/ui/KnoxLogo";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { useKnoxStore } from "@/store/useKnoxStore";
import { useTour } from "@/hooks/useTour";
import { cn } from "@/lib/cn";
import { TOUR_STEPS, MCP_SAMPLE_SNIPPET } from "./tourSteps";
import { renderTourIcon } from "./tourIcons";
import { TourVisualCard } from "./TourVisualCard";
import { TourPeekBar } from "./TourPeekBar";

export const OnboardingTourModal: React.FC = () => {
  const { isTourOpen, setActiveTab, setOnboardingOpen, showToast } = useKnoxStore();
  const {
    currentStepIndex,
    currentStep,
    totalSteps,
    isFirstStep,
    isLastStep,
    dontShowAgain,
    setDontShowAgain,
    goToNextStep,
    goToPrevStep,
    goToStep,
    skipTour,
    completeTour,
  } = useTour(TOUR_STEPS);

  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [isPeekMode, setIsPeekMode] = useState(false);

  React.useEffect(() => {
    if (!isTourOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
      if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        setIsPeekMode((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isTourOpen]);

  if (!isTourOpen) return null;

  const handleCopyMcp = () => {
    try {
      navigator.clipboard.writeText(MCP_SAMPLE_SNIPPET);
      setCopiedSnippet(true);
      showToast("Copied standard Knox MCP config to clipboard", "success");
      setTimeout(() => setCopiedSnippet(false), 2000);
    } catch {
      showToast("Failed to copy snippet to clipboard", true);
    }
  };

  const handleActionExploreGraph = () => {
    setActiveTab("graph");
    completeTour();
  };
  const handleActionIngestTranscript = () => {
    setActiveTab("ingest");
    completeTour();
  };
  const handleActionSetupWorkspace = () => {
    completeTour();
    setOnboardingOpen(true);
  };

  if (isPeekMode) {
    return (
      <TourPeekBar
        currentStepIndex={currentStepIndex}
        currentStep={currentStep}
        totalSteps={totalSteps}
        isFirstStep={isFirstStep}
        isLastStep={isLastStep}
        goToStep={goToStep}
        goToPrevStep={goToPrevStep}
        goToNextStep={goToNextStep}
        skipTour={skipTour}
        onExpand={() => setIsPeekMode(false)}
      />
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Welcome and Getting Started Tour"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/20 animate-in fade-in duration-150"
    >
      <div className="w-full max-w-4xl bg-card border border-primary/30 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-foreground">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-border-subtle flex items-center justify-between bg-background/50">
          <div className="flex items-center gap-3">
            <KnoxLogo className="h-6 w-auto" />
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold tracking-tight text-foreground font-mono">
                Getting Started Tour
              </span>
              <Badge variant="outline" className="font-mono text-2xs">
                Step {currentStepIndex + 1} of {totalSteps}
              </Badge>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Live background window indicator */}
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/10 border border-primary/25 text-primary text-2xs font-mono font-medium">
              <span className="size-1.5 rounded-full bg-primary " />
              <span>Live Window: #{currentStep.tabId || "dashboard"}</span>
            </div>

            {/* Peek Window Toggle */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsPeekMode(true)}
              className="h-8 text-2xs gap-1.5 border-border hover:border-primary/40 text-muted-foreground hover:text-foreground"
              title="Minimize modal into floating bottom bar to view full background window (press 'P')"
            >
              <Eye className="size-3.5 text-primary" />
              <span className="hidden sm:inline">Peek Window</span>
            </Button>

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

        {/* Modal Body: Two-Column Responsive Layout */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-12 gap-6 min-h-[380px]">
          {/* Left Column: Explanation & Highlights */}
          <div className="md:col-span-7 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Badge
                  variant={currentStep.badgeVariant || "default"}
                  className="uppercase font-mono text-2xs"
                >
                  {currentStep.badge}
                </Badge>
              </div>

              <div>
                <h3 className="text-lg font-bold text-foreground leading-snug tracking-tight">
                  {currentStep.title}
                </h3>
                <p className="text-xs text-primary font-medium mt-1">
                  {currentStep.subtitle}
                </p>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                {currentStep.description}
              </p>
            </div>

            {/* Highlights List */}
            <div className="space-y-2.5 pt-2 border-t border-border-subtle">
              {currentStep.highlights.map((h, i) => (
                <div key={i} className="flex items-start gap-2.5 text-xs">
                  <div className="p-1 rounded-md bg-primary/10 text-primary shrink-0 mt-0.5">
                    {renderTourIcon(h.iconName, "size-3.5")}
                  </div>
                  <div className="min-w-0">
                    <span className="font-semibold text-foreground mr-1.5">
                      {h.label}:
                    </span>
                    <span className="text-muted-foreground text-xs leading-relaxed">
                      {h.detail}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Column: Visual Preview Card */}
          <div className="md:col-span-5 h-[340px] md:h-auto">
            <TourVisualCard
              step={currentStep}
              copiedSnippet={copiedSnippet}
              onCopyMcp={handleCopyMcp}
              onExploreGraph={handleActionExploreGraph}
              onIngestTranscript={handleActionIngestTranscript}
              onSetupWorkspace={handleActionSetupWorkspace}
            />
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-border-subtle bg-background/50 flex flex-col sm:flex-row items-center justify-between gap-3">
          {/* Don't show again toggle */}
          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer hover:text-foreground select-none">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
              className="rounded border-border accent-primary cursor-pointer size-3.5"
            />
            <span>Don't show this again</span>
          </label>

          {/* Step Pill Indicators */}
          <div className="flex items-center gap-1.5">
            {TOUR_STEPS.map((step, idx) => (
              <button
                key={step.id}
                type="button"
                onClick={() => goToStep(idx)}
                className={cn(
                  "size-2 rounded-full transition-all duration-200 cursor-pointer",
                  idx === currentStepIndex
                    ? "w-6 bg-primary"
                    : "bg-muted-foreground/30 hover:bg-muted-foreground/60"
                )}
                aria-label={`Jump to step ${idx + 1}`}
                title={step.title}
              />
            ))}
          </div>

          {/* Navigation Controls */}
          <div className="flex items-center gap-2">
            {!isLastStep && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={skipTour}
                className="text-muted-foreground hover:text-foreground text-xs"
              >
                Skip Tour
              </Button>
            )}

            {!isFirstStep && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={goToPrevStep}
                className="text-xs font-medium"
              >
                <ChevronLeft className="size-3.5 mr-1" />
                <span>Back</span>
              </Button>
            )}

            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={goToNextStep}
              className="text-xs font-semibold"
            >
              <span>{isLastStep ? "Get Started" : "Next"}</span>
              <ChevronRight className="size-3.5 ml-1" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
