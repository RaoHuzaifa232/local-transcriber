/** Versions shown in the UI footer. */
export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
}

/** The only bridge between the UI and the main process, exposed as `window.api` by electron/preload.ts. */
export interface Api {
  info(): Promise<AppInfo>;
}
