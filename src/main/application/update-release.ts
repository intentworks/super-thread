import { z } from "zod";

const repository = "intentworks/super-thread";
const releasesUrl = `https://github.com/${repository}/releases`;
const latestReleaseUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const stableVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export type MacArchitecture = "arm64" | "x64";
export type UpdatePlatform = "darwin" | "win32";
export interface UpdateRelease {
  version: string;
  notesUrl: string;
  assets: unknown[];
}
export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

const releaseSchema = z.object({
  tag_name: z.string().max(64),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.unknown())
});
const assetSchema = z.object({
  name: z.string(),
  state: z.literal("uploaded"),
  size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/)
});

function versionParts(version: string): bigint[] | undefined {
  return stableVersion.test(version) ? version.split(".").map(part => BigInt(part)) : undefined;
}

export async function findUpdate(current: string, fetch: typeof globalThis.fetch): Promise<UpdateRelease | undefined> {
  const currentParts = versionParts(current);
  if (!currentParts) throw new Error("The running app does not have a stable version number.");
  const response = await fetch(latestReleaseUrl, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
    cache: "no-store",
    credentials: "omit"
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
  const result = releaseSchema.safeParse(await response.json());
  if (!result.success) throw new Error("GitHub returned invalid release information.");

  const { tag_name: tag, draft, prerelease, assets } = result.data;
  if (draft || prerelease || !tag.startsWith("v")) return undefined;
  const version = tag.slice(1);
  const latest = versionParts(version);
  const difference = latest?.findIndex((part, index) => part !== currentParts[index]) ?? -1;
  if (!latest || difference < 0 || latest[difference]! < currentParts[difference]!) return undefined;

  return { version, notesUrl: `${releasesUrl}/tag/${tag}`, assets };
}

export function macArchitecture(arch: string, translated: boolean): MacArchitecture | undefined {
  if (arch === "arm64" || (arch === "x64" && translated)) return "arm64";
  return arch === "x64" ? "x64" : undefined;
}

export function selectUpdateAsset(release: UpdateRelease, arch: MacArchitecture | undefined): UpdateAsset {
  if (!arch) throw new Error("There is no update for this Mac architecture.");
  const name = `SuperThread-${release.version}-${arch}.dmg`;
  for (const entry of release.assets) {
    const result = assetSchema.safeParse(entry);
    if (result.success && result.data.name === name) {
      return {
        name,
        url: `${releasesUrl}/download/v${release.version}/${name}`,
        size: result.data.size,
        sha256: result.data.digest.slice("sha256:".length)
      };
    }
  }
  throw new Error("The release has no verifiable disk image for this Mac. Try again later or view the release notes.");
}

export function selectPlatformUpdateAsset(release: UpdateRelease, platform: UpdatePlatform, arch: string): UpdateAsset {
  if (platform === "darwin") return selectUpdateAsset(release, macArchitecture(arch, false));
  if (arch !== "x64") throw new Error("There is no Windows update for this architecture.");
  const name = `SuperThread-${release.version}-x64.exe`;
  for (const entry of release.assets) {
    const result = assetSchema.safeParse(entry);
    if (result.success && result.data.name === name) return { name, url: `${releasesUrl}/download/v${release.version}/${name}`, size: result.data.size, sha256: result.data.digest.slice("sha256:".length) };
  }
  throw new Error("The release has no verifiable Windows installer. Try again later or view the release notes.");
}
