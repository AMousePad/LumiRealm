export interface RuntimeVersionInfo {
  readonly extensionVersion: string;
  readonly minimumLumiverseVersion: string;
  readonly hostVersion: string;
}

export interface LumiverseBuildInfo {
  readonly backend: string;
  readonly frontend: string;
  readonly commit: string | null;
  readonly branch: string | null;
}

export interface HostBuildReport {
  readonly hostVersion: string;
  readonly minimumLumiverseVersion: string;
  readonly build: LumiverseBuildInfo | null;
  readonly buildError: string | null;
}

export async function readHostBuildReport(
  info: RuntimeVersionInfo,
  version: { readonly getInfo: () => Promise<LumiverseBuildInfo> },
): Promise<HostBuildReport> {
  const base = { hostVersion: info.hostVersion, minimumLumiverseVersion: info.minimumLumiverseVersion };
  try {
    return { ...base, build: await version.getInfo(), buildError: null };
  } catch (err) {
    return { ...base, build: null, buildError: err instanceof Error ? err.message : String(err) };
  }
}

export function readRuntimeVersionInfo(source: {
  readonly manifest: {
    readonly version: string;
    readonly minimum_lumiverse_version?: string;
  };
  readonly host: { readonly lumiverseVersion: string };
}): RuntimeVersionInfo {
  const minimumLumiverseVersion = source.manifest.minimum_lumiverse_version?.trim();
  if (!minimumLumiverseVersion) {
    throw new Error('LumiRealm requires a non-empty spindle.manifest.minimum_lumiverse_version');
  }
  return {
    extensionVersion: source.manifest.version,
    minimumLumiverseVersion,
    hostVersion: source.host.lumiverseVersion,
  };
}
