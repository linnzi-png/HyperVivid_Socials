import "server-only";
import { NETWORK_LABELS, SOCIAL_NETWORKS, type SocialNetwork } from "@hypervivid/core";
import {
  createFacebookAdapter,
  createInstagramAdapter,
  createLinkedInAdapter,
  createTikTokAdapter,
  createYouTubeAdapter,
  type PublisherAdapter,
} from "@hypervivid/publishers";

/**
 * Which networks this deployment can connect and publish to. A network is
 * "ready" only when its adapter exists AND its developer app credentials are
 * in the environment; nothing pretends to work before that.
 */
export type NetworkAvailability = "ready" | "needs_setup" | "coming_soon";

interface NetworkSetup {
  build?: (clientId: string, clientSecret: string, extra: string) => PublisherAdapter;
  idEnv: string;
  secretEnv: string;
  /** A third value the network cannot work without (not a secret). */
  extraEnv?: string;
}

const SETUP: Record<SocialNetwork, NetworkSetup> = {
  tiktok: {
    build: (clientId, clientSecret) => createTikTokAdapter({ clientId, clientSecret }),
    idEnv: "TIKTOK_CLIENT_KEY",
    secretEnv: "TIKTOK_CLIENT_SECRET",
  },
  youtube: {
    build: (clientId, clientSecret) => createYouTubeAdapter({ clientId, clientSecret }),
    idEnv: "GOOGLE_CLIENT_ID",
    secretEnv: "GOOGLE_CLIENT_SECRET",
  },
  // One Meta app for both. Instagram signs in through a Facebook Login for
  // Business configuration, named by its id.
  instagram: {
    build: (clientId, clientSecret, configId) => createInstagramAdapter({ clientId, clientSecret, configId }),
    idEnv: "META_APP_ID",
    secretEnv: "META_APP_SECRET",
    extraEnv: "INSTAGRAM_CONFIG_ID",
  },
  facebook: {
    build: (clientId, clientSecret) => createFacebookAdapter({ clientId, clientSecret }),
    idEnv: "META_APP_ID",
    secretEnv: "META_APP_SECRET",
  },
  linkedin: {
    build: (clientId, clientSecret) => createLinkedInAdapter({ clientId, clientSecret }),
    idEnv: "LINKEDIN_CLIENT_ID",
    secretEnv: "LINKEDIN_CLIENT_SECRET",
  },
};

export function availability(network: SocialNetwork): NetworkAvailability {
  const setup = SETUP[network];
  if (!setup.build) return "coming_soon";
  const ready =
    process.env[setup.idEnv] && process.env[setup.secretEnv] && (!setup.extraEnv || process.env[setup.extraEnv]);
  return ready ? "ready" : "needs_setup";
}

const built = new Map<SocialNetwork, PublisherAdapter>();

/** The adapter for a network, or null when it is not ready on this deployment. */
export function getAdapter(network: SocialNetwork): PublisherAdapter | null {
  if (availability(network) !== "ready") return null;
  let adapter = built.get(network);
  if (!adapter) {
    const setup = SETUP[network];
    adapter = setup.build!(
      process.env[setup.idEnv]!,
      process.env[setup.secretEnv]!,
      setup.extraEnv ? process.env[setup.extraEnv]! : "",
    );
    built.set(network, adapter);
  }
  return adapter;
}

export function networkStatuses(): { network: SocialNetwork; label: string; availability: NetworkAvailability }[] {
  return SOCIAL_NETWORKS.map((network) => ({ network, label: NETWORK_LABELS[network], availability: availability(network) }));
}

/** Public base URL for OAuth redirects. Must match each developer console exactly. */
export function appUrl(fallbackOrigin: string): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? fallbackOrigin).replace(/\/$/, "");
}

export function connectCallbackUrl(base: string, network: SocialNetwork): string {
  return `${base}/api/connect/${network}/callback`;
}
