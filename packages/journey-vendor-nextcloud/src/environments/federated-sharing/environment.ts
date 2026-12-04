import { readFile } from "node:fs/promises";
import type { JourneyEnvironment } from "@openuji/journey-runner";

import {
  deleteFileIfExists,
  deleteOcsResource,
  ensureFileExists,
  expectOk,
  isFixtureShare,
  listOcsShares,
  nextcloudFetch,
  ocsUrl,
  pollUntil,
  davFileUrl,
  type NextcloudTouchpointConfig,
  type NextcloudUserConfig,
  type OcsShare
} from "../../shared/ocs.js";

export type NextcloudFederatedSharingEnvironmentOptions = {
  sharerTouchpoint: NextcloudTouchpointConfig;
  recipientTouchpoint: NextcloudTouchpointConfig;
  sharerUser: NextcloudUserConfig;
  recipientUser: NextcloudUserConfig;
  fixturePath: string;
  fixtureFileName: string;
  effectIds: {
    shareCreated: string;
    shareAccepted: string;
  };
  preserveFixtures?: boolean;
  /** Explicit fixture preconditions, reset before each input mode execution. */
  recipientViewConfig?: Readonly<Record<string, Readonly<Record<string, string | number | boolean>>>>;
  timeoutMs?: number;
};

/** Owns the Nextcloud OCS/WebDAV lifecycle for a federated file-sharing fixture. */
export function createNextcloudFederatedSharingEnvironment(
  options: NextcloudFederatedSharingEnvironmentOptions
): JourneyEnvironment {
  if (!options.fixtureFileName || /[\\/]/.test(options.fixtureFileName) || [".", ".."].includes(options.fixtureFileName)) {
    throw new Error("fixtureFileName must be a file name without path segments");
  }
  if (options.effectIds.shareCreated === options.effectIds.shareAccepted) {
    throw new Error("Federated sharing effect IDs must be distinct");
  }
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new Error("timeoutMs must be a positive number");
  }
  const sharerBase = Object.freeze({ baseURL: options.sharerTouchpoint.baseURL });
  const recipientBase = Object.freeze({ baseURL: options.recipientTouchpoint.baseURL });
  const { sharerUser, recipientUser, fixtureFileName } = options;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const fixtureFilePath = `/${fixtureFileName}`;
  const fixtureUrl = options.fixturePath;
  const recipientViewConfig = structuredClone(options.recipientViewConfig ?? {});
  type ScopedTouchpoints = Readonly<{
    sharer: Readonly<NextcloudTouchpointConfig>;
    recipient: Readonly<NextcloudTouchpointConfig>;
  }>;
  const at = (signal?: AbortSignal): ScopedTouchpoints => Object.freeze({
    sharer: Object.freeze({ ...sharerBase, signal }),
    recipient: Object.freeze({ ...recipientBase, signal })
  });
  const effectChecks: Readonly<Record<string, (touchpoints: ScopedTouchpoints) => Promise<void>>> = Object.freeze({
    [options.effectIds.shareCreated]: expectOutgoingFederatedShareExists,
    [options.effectIds.shareAccepted]: expectAcceptedFederatedShareHasMountedFile
  });

  const environment: JourneyEnvironment = {
    setup: async (context, resources) => {
      if (!options.preserveFixtures) {
        resources.defer("Nextcloud federated-share fixture cleanup", (signal) =>
          removeFixtureShares(at(signal ?? AbortSignal.timeout(timeoutMs))));
      }
      const touchpoints = at(context.signal);
      for (const [view, settings] of Object.entries(recipientViewConfig)) {
        for (const [key, value] of Object.entries(settings)) {
          const response = await nextcloudFetch(touchpoints.recipient, recipientUser,
            new URL("/apps/files/api/v1/views", touchpoints.recipient.baseURL), {
              method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ view, key, value })
            });
          if (!response.ok) throw new Error(`Could not prepare recipient view ${view}: ${response.status}`);
        }
      }
      await ensureFederatedShareFixtureIsClean(touchpoints);
    },
    verifyEffect: ({ effect, context }) => {
      const verify = effectChecks[effect.id];
      if (!verify) throw new Error(`No Nextcloud effect verifier for ${effect.id}`);
      return verify(at(context.signal));
    }
  };

  async function removeFixtureShares(touchpoints: ScopedTouchpoints): Promise<void> {
    let failures: readonly unknown[] = Object.freeze([]);
    for (const cleanup of [
      () => deleteIncomingRemoteShares(touchpoints.recipient, recipientUser),
      () => deleteFileIfExists(touchpoints.recipient, recipientUser, fixtureFileName),
      () => deleteOutgoingSharesForPath(touchpoints.sharer, sharerUser, fixtureFilePath)
    ]) { try { await cleanup(); } catch (error) { failures = Object.freeze([...failures, error]); } }
    if (failures.length) throw new AggregateError(failures, `Nextcloud fixture cleanup failed: ${failures.map((error) => error instanceof Error ? error.message : String(error)).join("; ")}`);
  }

  async function ensureFederatedShareFixtureIsClean(touchpoints: ScopedTouchpoints): Promise<void> {
    await deleteIncomingRemoteShares(touchpoints.recipient, recipientUser);
    await deleteFileIfExists(touchpoints.recipient, recipientUser, fixtureFileName);
    await deleteOutgoingSharesForPath(touchpoints.sharer, sharerUser, fixtureFilePath);
    await ensureFileExists(
      touchpoints.sharer,
      sharerUser,
      fixtureFileName,
      await readFile(fixtureUrl)
    );
    await expectFederatedShareFixtureIsClean(touchpoints);
  }

  async function expectOutgoingFederatedShareExists(touchpoints: ScopedTouchpoints): Promise<void> {
    await pollUntil(
      async () => {
        const shares = await listOcsShares(
          touchpoints.sharer,
          sharerUser,
          "/apps/files_sharing/api/v1/shares",
          { path: fixtureFilePath }
        ).catch((error) => `sharer-outgoing:${String(error)}`);
        if (typeof shares === "string") return shares;

        return shares.some(isFixtureShare(fixtureFileName)) ? "ok" : "sharer-outgoing:missing";
      },
      {
        message: "Outgoing federated share should exist",
        signal: touchpoints.sharer.signal,
        timeoutMs
      }
    );
  }

  async function expectAcceptedFederatedShareHasMountedFile(touchpoints: ScopedTouchpoints): Promise<void> {
    await pollUntil(
      async () => {
        const shares = await listOcsShares(
          touchpoints.recipient,
          recipientUser,
          "/apps/files_sharing/api/v1/remote_shares"
        ).catch((error) => `remote-shares:${String(error)}`);
        if (typeof shares === "string") return shares;

        const share = shares.find(isFixtureShare(fixtureFileName));
        if (!share) return "remote-share:missing";
        if (String(share.accepted) !== "1") return `remote-share:accepted:${String(share.accepted)}`;
        if (!share.file_id) return "remote-share:file-id-missing";
        if (!share.mimetype) return "remote-share:mimetype-missing";
        if (share.permissions == null) return "remote-share:permissions-missing";

        const response = await nextcloudFetch(
          touchpoints.recipient,
          recipientUser,
          davFileUrl(touchpoints.recipient, recipientUser, fixtureFileName),
          { method: "HEAD" }
        );
        return response.ok ? "ok" : `webdav:${response.status}`;
      },
      {
        message: `Accepted remote share should be mounted as ${fixtureFileName}`,
        signal: touchpoints.recipient.signal,
        timeoutMs
      }
    );
  }

  async function deleteOutgoingSharesForPath(
    touchpoint: NextcloudTouchpointConfig,
    user: NextcloudUserConfig,
    path: string
  ): Promise<void> {
    const file = await nextcloudFetch(touchpoint, user, davFileUrl(touchpoint, user, fixtureFileName), { method: "HEAD" });
    if (file.status === 404) return;
    await expectOk(file, `check fixture before outgoing-share cleanup for ${user.username}`);
    const shares = await listOcsShares(touchpoint, user, "/apps/files_sharing/api/v1/shares", {
      path
    });

    await Promise.all(
      shares.map((share) =>
        deleteOcsResource(
          touchpoint,
          user,
          `/apps/files_sharing/api/v1/shares/${encodeURIComponent(String(share.id))}`
        )
      )
    );
  }

  async function deleteIncomingRemoteShares(
    touchpoint: NextcloudTouchpointConfig,
    user: NextcloudUserConfig
  ): Promise<void> {
    const endpoints = [
      "/apps/files_sharing/api/v1/remote_shares",
      "/apps/files_sharing/api/v1/remote_shares/pending"
    ];

    for (const endpoint of endpoints) {
      const response = await nextcloudFetch(touchpoint, user, ocsUrl(touchpoint, endpoint));
      if (!response.ok) continue;
      const shares = await ocsDataArray(response).catch(() => []);
      await Promise.all(
        shares
          .filter(isFixtureShare(fixtureFileName))
          .map((share) =>
            deleteOcsResource(
              touchpoint,
              user,
              `${endpoint}/${encodeURIComponent(String(share.id))}`,
              true
            )
          )
      );
    }
  }


  async function expectFederatedShareFixtureIsClean(touchpoints: ScopedTouchpoints): Promise<void> {
    await pollUntil(
      async () => {
        const sharerShares = await listOcsShares(
          touchpoints.sharer,
          sharerUser,
          "/apps/files_sharing/api/v1/shares",
          { path: fixtureFilePath }
        );
        if (sharerShares.length > 0) return `sharer-outgoing:${sharerShares.length}`;

        const recipientShares = await listOcsShares(
          touchpoints.recipient,
          recipientUser,
          "/apps/files_sharing/api/v1/remote_shares"
        );
        if (recipientShares.some(isFixtureShare(fixtureFileName))) return "recipient-remote-share:present";

        const pendingRecipientShares = await listOcsShares(
          touchpoints.recipient,
          recipientUser,
          "/apps/files_sharing/api/v1/remote_shares/pending"
        );
        if (pendingRecipientShares.some(isFixtureShare(fixtureFileName))) {
          return "recipient-pending-share:present";
        }

        const recipientFile = await nextcloudFetch(
          touchpoints.recipient,
          recipientUser,
          davFileUrl(touchpoints.recipient, recipientUser, fixtureFileName),
          { method: "HEAD" }
        );
        if (recipientFile.ok) return "recipient-file:present";
        if (recipientFile.status !== 404) return `recipient-file:${recipientFile.status}`;

        const sharerFile = await nextcloudFetch(
          touchpoints.sharer,
          sharerUser,
          davFileUrl(touchpoints.sharer, sharerUser, fixtureFileName),
          { method: "HEAD" }
        );
        return sharerFile.ok ? "ok" : `sharer-file:${sharerFile.status}`;
      },
      {
        message: "Federated share fixture should be clean before the journey",
        signal: touchpoints.sharer.signal,
        timeoutMs
      }
    );
  }

  async function ocsDataArray(response: Response): Promise<OcsShare[]> {
    const payload = (await response.json()) as { ocs?: { data?: unknown } };
    return Array.isArray(payload.ocs?.data) ? (payload.ocs.data as OcsShare[]) : [];
  }

  return environment;
}
