import { readFileSync } from "fs";
import { configManager } from "./lib/admin/config-manager";
import { waitForReadableAdminConfig } from "./lib/admin/config-readable";
import { IS_DESKTOP_BUILD } from "./lib/desktop/flag";
import { initAdminPassword } from "./lib/admin/password";
import { detectSetupState } from "./lib/setup/state";
import { ensureSetupToken } from "./lib/setup/token";
import { ensureSessionSecret } from "./lib/auth/session-secret";
import { bootState, getStore, localBootState, setLocalBootState, sharedStoreUrl } from "./lib/shared-store";
import { bootSharedMode } from "./lib/shared-store/boot";
import { importLocalData } from "./lib/shared-store/import";
import { exportSharedData } from "./lib/shared-store/export";
import { logger, isJsonLogFormat } from "./lib/logger";
import { installBodyBudget } from "./lib/security/request-body-budget";
import { errorMessage } from "./lib/error-message";
import { unsafeNodeVersion } from "./lib/node-version";
import { mixedBuild } from "./lib/installed-build";
import { envFlag, reportEnvSwitches } from "@/lib/env-flag";
import { CONFIG_ENV_MAP } from "./lib/admin/types";

const pkg = JSON.parse(
  readFileSync(`${process.cwd()}/package.json`, "utf-8")
);
// The compiled version is the one that runs; package.json can be from another release (lib/installed-build.ts).
const current: string = process.env.NEXT_PUBLIC_APP_VERSION || pkg.version || "0.0.0";
logger.info(`Bulwark Webmail v${current}`, { version: current });
const mixed = mixedBuild();
if (mixed) {
  logger.error(
    `The files in ${process.cwd()} are from two releases: VERSION says ${mixed.installed}, but the compiled code in .next is ${mixed.running}, and that is what runs. ` +
    `Unpack ${mixed.installed} into an empty folder, so the hidden .next folder is replaced too, and restart Bulwark. After a git pull, run npm run build again.`,
    { ...mixed },
  );
}
const unsafeNode = unsafeNodeVersion();
if (unsafeNode) {
  logger.error(
    `Node.js ${unsafeNode} has a serious security hole (CVE-2026-143945): a request from outside can crash this server or run code on it. ` +
    "Update Node.js to 26.15.1 or later, or use Node.js 24, and restart Bulwark.",
  );
}

// Prometheus metrics, only with METRICS_TOKEN(_FILE): count every request
// from the first one on. https://bulwarkmail.org/docs/deployment/monitoring#metrics
if (process.env.METRICS_TOKEN?.trim() || process.env.METRICS_TOKEN_FILE?.trim()) {
  void import("./lib/metrics/http").then(({ installHttpMetrics }) => {
    if (installHttpMetrics()) logger.info("Metrics endpoint on at /api/metrics");
  });
}

// A ceiling on the request bodies held in memory at once, from the first
// request on (lib/security/request-body-budget.ts).
installBodyBudget();

// With REDIS_URL every replica shares one store (#1066). Without it,
// everything below runs exactly as it always has.
const shared = sharedStoreUrl() !== null;
// /api/ready answers 503 until the admin boot below is done (shared mode
// has its own boot state).
if (!shared) setLocalBootState("starting");

async function loadAdmin(): Promise<void> {
  // The desktop app has no admin who could repair the files.
  if (!IS_DESKTOP_BUILD) await waitForReadableAdminConfig();
  await configManager.load();
  await initAdminPassword();
}

reportEnvSwitches(Object.values(CONFIG_ENV_MAP).flatMap((m) => (m.type === "boolean" && m.envVar ? [m.envVar] : [])));

// SHARED_STORE_EXPORT=1 with REDIS_URL: write the store back into the data
// dirs (the way back to one instance), then exit instead of serving.
const exportOnly = shared && envFlag("SHARED_STORE_EXPORT") === true;

async function exportAndExit(): Promise<never> {
  const store = getStore();
  for (;;) {
    try {
      await store.ping(2000);
      break;
    } catch {
      logger.warn("Export: waiting for the shared store");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  const written = await exportSharedData();
  logger.info("Export from the shared store done; start without REDIS_URL on this volume now.", { written });
  process.exit(0);
}

async function bootShared(): Promise<void> {
  await bootSharedMode({ version: current, importLocal: importLocalData, load: loadAdmin });
  if (bootState() !== "ready") throw new Error(`shared store boot ended in state ${bootState()}`);
}

// Initialize admin config and password bootstrap.
Promise.resolve()
  .then(() => (exportOnly ? exportAndExit() : shared ? bootShared() : loadAdmin()))
  .then(async () => {
    logger.info("Admin dashboard initialized");
    // With the signing keys in the data dir or the shared store, installed
    // plugin bundles without a signature (installs from 1.10.0 to 1.14.2) are
    // signed once, at the first start of this version, and with each new
    // hybrid (ML-DSA-65 + Ed25519) key once
    // (lib/admin/plugin-signature-backfill.ts). With a key from a *_FILE
    // variable, never. Nothing to do, no key made and nothing logged while no
    // plugin is installed.
    void import("./lib/admin/plugin-signature-backfill")
      .then(({ signInstalledBundles }) => signInstalledBundles())
      .then((signed) => { if (signed && signed.ed25519 + signed.hybrid > 0) logger.info("Signed installed plugin bundles once", { ...signed }); })
      .catch((err) => {
        const error = errorMessage(err);
        // Neither a busy registry nor a store outage says anything about the plugins: the pass runs again at the next start.
        if ((err as { code?: unknown } | null)?.code === "registry-busy") logger.warn("Another instance was changing the plugins at start, twice; installed plugins are checked for signatures at the next start", { error });
        else if ((err as Error | null)?.name === "StoreUnavailableError") logger.warn("The shared store is unavailable at start; installed plugins are checked for signatures at the next start", { error });
        else logger.warn("Could not sign installed plugin bundles; plugins without a valid signature are refused until they are installed again", { error });
      });
    // Errors routes catch and log, and errors Next reports (instrumentation.ts),
    // go to the error tracker when one is configured. Off otherwise.
    // https://bulwarkmail.org/docs/deployment/monitoring
    const { installServerErrorReporting } = await import("./lib/error-reporting/server");
    await installServerErrorReporting();
    // With a shared store, boot already made or loaded the secret.
    if (!shared) {
      try {
        if (await ensureSessionSecret()) {
          logger.info(
            "Generated a session secret in the admin state dir. Keep that dir on a " +
            "persistent volume, or set SESSION_SECRET, so restarts don't sign everyone out.",
          );
        }
      } catch (err) {
        logger.warn("Failed to generate a session secret", { error: errorMessage(err) });
      }
    }
    // App passwords made for phones that never picked them up: the module
    // knows how to delete them, and the ones a restart interrupted go on.
    void import("./lib/auth/pair-grant")
      .then(() => import("./lib/auth/pairing-store"))
      .then(({ resumePairingCleanup }) => resumePairingCleanup())
      .catch((err) => logger.warn("Could not pick up the clean-up of unused app passwords", { error: errorMessage(err) }));
    // If we're in bootstrap state (no JMAP_SERVER_URL env and no
    // setupComplete in config.json), generate/refresh the setup token and
    // print it to the logs so the operator can complete the web wizard
    // without execing into the container.
    if (detectSetupState() === "bootstrap") {
      try {
        const token = await ensureSetupToken();
        const port = process.env.PORT || "3000";
        // In the fragment, so the token stays out of access logs and Referer.
        const open = `http://<host>:${port}/setup#token=${token}`;
        if (isJsonLogFormat()) {
          logger.info("Setup required", { token, open, expiresIn: "1h" });
        } else {
          for (const line of [
            "==============================================================",
            "  SETUP REQUIRED",
            `  Token: ${token}`,
            `  Open:  ${open}`,
            "  Token expires in 1 hour. Restart the container to reissue.",
            "==============================================================",
          ]) logger.info(line);
        }
      } catch (err) {
        logger.warn("Failed to issue setup token", { error: errorMessage(err) });
      }
    }
    const { reportServersWithoutClientSecret } = await import("./lib/oauth/token-exchange");
    reportServersWithoutClientSecret();
    if (!shared) setLocalBootState("done");
  })
  .then(async () => {
    const { resolveFaviconUpstream } = await import("./lib/favicon-upstream");
    if (!resolveFaviconUpstream(process.env.FAVICON_UPSTREAM_URL)) {
      logger.warn("FAVICON_UPSTREAM_URL is not usable, so messages show no sender icons. Set an http(s) address with {domain} after the host, such as https://icons.example.com/{domain}.ico");
    }
    // Anonymous telemetry, off by default. Admins turn it on in the admin UI
    // or with BULWARK_TELEMETRY=on; BULWARK_TELEMETRY=off or an empty
    // collector URL keeps it from sending.
    // See https://bulwarkmail.org/docs/legal/privacy/telemetry
    const { startScheduler, stopScheduler, markProcessStart } = await import("./lib/telemetry");
    markProcessStart();
    // Instant error counts: a one-minute tick that sends only while the
    // error-count consent is "instant".
    const instantErrors = await import("./lib/telemetry/instant-errors");
    // Hourly check against version.telemetry.bulwarkmail.org. Disable with
    // BULWARK_UPDATE_CHECK=off or override the endpoint with
    // BULWARK_UPDATE_CHECK_URL.
    const versionCheck = await import("./lib/version-check");
    // Daily exchange with the licence server, only while a licence is
    // installed: renewal and the usage report. Off with
    // BULWARK_LICENSE_SYNC=off. See https://bulwarkmail.org/docs/licensing
    const license = await import("./lib/license");
    // All run on one replica of the deployment, the scheduler leader
    // (#1066); a single instance always leads.
    const { startSchedulerLeader, stopSchedulerLeader } = await import("./lib/scheduler-leader");
    await startSchedulerLeader([
      { name: "telemetry", start: startScheduler, stop: stopScheduler },
      { name: "telemetry-errors", start: instantErrors.startInstantErrors, stop: instantErrors.stopInstantErrors },
      { name: "version-check", start: versionCheck.startScheduler, stop: versionCheck.stopScheduler },
      // A desktop app is one person's mail client, not a server someone licenses.
      ...(process.env.NEXT_PUBLIC_BULWARK_DESKTOP === "1"
        ? []
        : [{ name: "license", start: license.startScheduler, stop: license.stopScheduler }]),
    ]);
    // On SIGTERM (an update swapping the container, a rollout) the jobs stop
    // and the lease goes to another replica; Next's own handler still exits.
    const { stopOnTerminate } = await import("./lib/server/stop-on-terminate");
    stopOnTerminate(() => {
      logger.info("Stopping scheduled jobs for shutdown");
      return stopSchedulerLeader();
    });
    if (process.env.NEXT_PUBLIC_BULWARK_DESKTOP === "1") {
      (await import("./lib/desktop/server-links")).installDesktopServerLinks();
    }
  })
  .catch((err) => {
    logger.warn("Admin dashboard init skipped", { error: errorMessage(err) });
    if (!shared && localBootState() === "starting") setLocalBootState("failed");
  });
