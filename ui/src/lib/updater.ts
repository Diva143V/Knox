export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "unsupported"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  version?: string;
  notes?: string;
  progress?: number | null;
  error?: string;
}

export interface PendingUpdate {
  version: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (event: {
      event: "Started" | "Progress" | "Finished";
      data: { contentLength?: number; chunkLength?: number };
    }) => void
  ) => Promise<void>;
}

export function isTauriUpdaterSupported(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function formatUpdateStatus(state: UpdateState): string {
  switch (state.status) {
    case "checking":
      return "Checking for updates…";
    case "up-to-date":
      return "You are running the latest version.";
    case "available":
      return state.version ? `Version ${state.version} is available.` : "An update is available.";
    case "downloading":
      return typeof state.progress === "number"
        ? `Downloading update… ${Math.min(100, Math.max(0, Math.round(state.progress)))}%`
        : "Downloading update…";
    case "installing":
      return "Installing update and restarting…";
    case "unsupported":
      return "In-app updates are only available in the desktop app.";
    case "error":
      return state.error ? `Update check failed: ${state.error}` : "Update check failed.";
    case "idle":
    default:
      return "Signed Windows updates via GitHub Releases.";
  }
}

export function computeDownloadPercent(downloaded: number, total?: number): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.max(0, (downloaded / total) * 100));
}

export function normalizeUpdateError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  const msg = String(err ?? "").trim();
  return msg || "Unknown error";
}

let cachedUpdate: PendingUpdate | null = null;

export async function checkForAppUpdate(): Promise<UpdateState> {
  if (!isTauriUpdaterSupported()) {
    cachedUpdate = null;
    return { status: "unsupported" };
  }
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) {
      cachedUpdate = null;
      return { status: "up-to-date" };
    }
    cachedUpdate = update as unknown as PendingUpdate;
    return {
      status: "available",
      version: update.version,
      notes: update.body ?? undefined,
    };
  } catch (err) {
    cachedUpdate = null;
    return { status: "error", error: normalizeUpdateError(err) };
  }
}

export async function installAppUpdate(
  onProgress?: (state: UpdateState) => void
): Promise<UpdateState> {
  if (!isTauriUpdaterSupported()) {
    return { status: "unsupported" };
  }
  if (!cachedUpdate) {
    return { status: "error", error: "No pending update found. Check for updates first." };
  }
  try {
    let totalBytes: number | undefined;
    let downloadedBytes = 0;

    onProgress?.({
      status: "downloading",
      version: cachedUpdate.version,
      progress: 0,
    });

    await cachedUpdate.downloadAndInstall((event) => {
      if (event.event === "Started") {
        totalBytes = event.data.contentLength;
        downloadedBytes = 0;
        onProgress?.({
          status: "downloading",
          version: cachedUpdate?.version,
          progress: computeDownloadPercent(downloadedBytes, totalBytes),
        });
      } else if (event.event === "Progress") {
        downloadedBytes += event.data.chunkLength ?? 0;
        onProgress?.({
          status: "downloading",
          version: cachedUpdate?.version,
          progress: computeDownloadPercent(downloadedBytes, totalBytes),
        });
      } else if (event.event === "Finished") {
        onProgress?.({
          status: "installing",
          version: cachedUpdate?.version,
          progress: 100,
        });
      }
    });

    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
    return { status: "installing", version: cachedUpdate.version, progress: 100 };
  } catch (err) {
    return { status: "error", error: normalizeUpdateError(err) };
  }
}
