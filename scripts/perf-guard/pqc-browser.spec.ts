import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * lib/pqc in a real browser (pqc-browser.config.ts). Chromium 155+ has X-Wing
 * (`MLKEM768-X25519`), ML-DSA-65 and Ed25519 in WebCrypto: here the native
 * path runs against the standards' vectors and against noble, in both
 * directions, and the window handover runs between this build and the one
 * from before X-Wing. Firefox and WebKit (PQC_BROWSERS=all) have none of it
 * natively and run the noble half. The timings at the end are the noble path
 * at a throttled CPU; they are printed, not budgeted.
 */

const root = process.cwd();
const fixtures = join(root, "lib", "pqc", "__tests__", "fixtures");
const xwingVectors = JSON.parse(readFileSync(join(fixtures, "xwing.draft-11.json"), "utf8"));
const composite = JSON.parse(readFileSync(join(fixtures, "mldsa65-ed25519.rfc10073.json"), "utf8"));
const mldsa = JSON.parse(readFileSync(join(fixtures, "ml-dsa-65.acvp.json"), "utf8"));
const bulwarkSeal = JSON.parse(readFileSync(join(fixtures, "bulwark-seal.vectors.json"), "utf8"));
const bulwarkComposite = JSON.parse(readFileSync(join(fixtures, "mldsa65-ed25519.bulwark.json"), "utf8"));

let bundle = "";

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [join(root, "scripts", "perf-guard", "pqc-browser.entry.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    tsconfig: join(root, "tsconfig.json"),
    // App lock's modules read the build's environment, which a page without Next has none of.
    define: { "process.env": "{}" },
    logLevel: "silent",
  });
  bundle = result.outputFiles[0].text;
});

async function open(page: Page) {
  // A secure context, as WebCrypto needs, without a server.
  await page.route("https://pqc.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/pqc.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>pqc</title><script src=\"/pqc.js\"></script>" });
  });
  await page.goto("https://pqc.test/");
  await page.waitForFunction(() => typeof window.pqc === "object");
}

test("Chromium does X-Wing, ML-DSA-65 and Ed25519 natively; the others fall back to noble", async ({ page, browserName }) => {
  await open(page);
  const chosen = await page.evaluate(async () => {
    const halves = await window.pqc.loadCompositeHalves();
    return { xwing: (await window.pqc.loadXWing()).implementation, mldsa: halves.mldsa.implementation, ed25519: halves.ed25519.implementation };
  });
  if (browserName === "chromium") expect(chosen).toEqual({ xwing: "native", mldsa: "native", ed25519: "native" });
  else expect(chosen.xwing).toBe("noble");
});

test("the standards' vectors, on every implementation this browser has", async ({ page }) => {
  await open(page);
  const failures = await page.evaluate(async ({ xwingVectors, composite, mldsa, bulwarkSeal, bulwarkComposite }) => {
    const { pqc } = window;
    const out: string[] = [];
    const halves = await pqc.loadCompositeHalves();
    const kems = [pqc.kems.noble, ...((await pqc.loadXWing()).implementation === "native" ? [pqc.kems.native] : [])];
    for (const kem of kems) {
      for (const [index, vector] of xwingVectors.vectors.entries()) {
        const pair = await kem.fromSeed(pqc.hex(vector.seed));
        if (pqc.toHex(pair.publicKey) !== vector.pk) out.push(`${kem.implementation} X-Wing ${index}: public key`);
        if (pqc.toHex(await kem.decapsulate(pair.privateKey, pqc.hex(vector.ct))) !== vector.ss) out.push(`${kem.implementation} X-Wing ${index}: shared secret`);
      }
    }
    const mldsaHalves = [pqc.halves.noble.mldsa, ...(halves.mldsa.implementation === "native" ? [pqc.halves.native.mldsa] : [])];
    for (const half of mldsaHalves) {
      for (const vector of mldsa.keyGen) {
        if (pqc.toHex(await half.publicKey(pqc.hex(vector.seed))) !== vector.pk.toLowerCase()) out.push(`${half.implementation} ML-DSA keyGen ${vector.tcId}`);
      }
      for (const vector of [...mldsa.sigGenDeterministic, ...mldsa.sigGenHedged]) {
        if (!(await half.verify(pqc.hex(vector.pk), pqc.hex(vector.message), pqc.hex(vector.signature), pqc.hex(vector.context)))) out.push(`${half.implementation} ML-DSA verify ${vector.tcId}`);
      }
    }
    const tc = composite.tests.find((test: { tcId: string }) => test.tcId === "id-MLDSA65-Ed25519-SHA512");
    const mixes = [pqc.halves.noble, ...(halves.mldsa.implementation === "native" && halves.ed25519.implementation === "native" ? [pqc.halves.native] : [])];
    for (const [index, mix] of mixes.entries()) {
      const scheme = pqc.compositeForKnownAnswers(mix);
      if (pqc.toHex(await scheme.publicKey(pqc.b64(tc.sk))) !== pqc.toHex(pqc.b64(tc.pk))) out.push(`composite ${index}: public key`);
      if (!(await scheme.verify(pqc.b64(tc.pk), pqc.b64(composite.m), pqc.b64(tc.s), new Uint8Array(0)))) out.push(`composite ${index}: s`);
      if (!(await scheme.verify(pqc.b64(tc.pk), pqc.b64(composite.m), pqc.b64(tc.sWithContext), pqc.b64(composite.ctx)))) out.push(`composite ${index}: sWithContext`);
      if (await scheme.verify(pqc.b64(tc.pk), pqc.b64(composite.m), pqc.b64(tc.s), pqc.b64(composite.ctx))) out.push(`composite ${index}: accepted under the wrong context`);
      const own = bulwarkComposite;
      if (pqc.toHex(await scheme.publicKey(pqc.hex(own.secretKey))) !== own.publicKey) out.push(`Bulwark composite ${index}: public key`);
      const utf8 = (text: string) => new TextEncoder().encode(text);
      if (!(await scheme.verify(pqc.hex(own.publicKey), pqc.hex(own.message), pqc.hex(own.signature), utf8(own.context)))) out.push(`Bulwark composite ${index}: signature`);
      for (const entry of own.mustFail.filter((e: { context: string }) => e.context !== '' && !e.context.endsWith('-v2'))) {
        if (await scheme.verify(pqc.hex(entry.publicKey), pqc.hex(entry.message), pqc.hex(entry.signature), utf8(entry.context))) out.push(`Bulwark composite ${index} took: ${entry.name}`);
      }
      for (const entry of own.ed25519) {
        const got = await mix.ed25519.verify(pqc.hex(entry.publicKey), pqc.hex(entry.message), pqc.hex(entry.signature), new Uint8Array(0));
        if (got !== entry.valid) out.push(`Ed25519 ${index}: ${entry.name} gave ${got}`);
      }
    }
    for (const sealer of [pqc.sealers.noble, ...((await pqc.loadXWing()).implementation === "native" ? [pqc.sealers.native] : [])]) {
      for (const vector of bulwarkSeal.vectors) {
        const recipient = await sealer.recipientFromSeed(pqc.hex(vector.seed));
        if (pqc.toHex(recipient.publicKey) !== vector.publicKey) out.push(`Bulwark seal ${vector.name}: public key`);
        const opened = await recipient.open(vector.box, vector.purpose).then(pqc.toHex, () => null);
        if (opened !== vector.plaintext) out.push(`Bulwark seal ${vector.name}: box`);
      }
      for (const entry of bulwarkSeal.mustFail) {
        const recipient = await sealer.recipientFromSeed(pqc.hex(entry.seed));
        const unknown = await recipient.open(entry.box, entry.purpose).then(() => 'opened', (error: { unknownFormat?: boolean }) => error.unknownFormat);
        if (unknown !== false) out.push(`Bulwark seal must fail: ${entry.name} (${unknown})`);
      }
    }
    return out;
  }, { xwingVectors, composite, mldsa, bulwarkSeal, bulwarkComposite });
  expect(failures).toEqual([]);
});

test("native and noble seal for and sign for each other", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium has both");
  await open(page);
  const failures = await page.evaluate(async () => {
    const { pqc } = window;
    const out: string[] = [];
    const plain = new TextEncoder().encode("credentials");
    for (const [from, to] of [["native", "noble"], ["noble", "native"]] as const) {
      const kept = await pqc.sealers[to].generateSealingKey();
      const box = await pqc.sealers[from].seal(kept.publicKey, "bulwark-app-lock-seal-v2", plain);
      const opened = await (await pqc.sealers[to].recipientFromSeed(kept.seed)).open(box, "bulwark-app-lock-seal-v2");
      if (new TextDecoder().decode(opened) !== "credentials") out.push(`${from} sealed, ${to} opened (stored seed)`);
      const throwaway = await pqc.sealers[to].createRecipient();
      const again = await throwaway.open(await pqc.sealers[from].seal(throwaway.publicKey, "bulwark-popout-seal-v2", plain), "bulwark-popout-seal-v2");
      if (new TextDecoder().decode(again) !== "credentials") out.push(`${from} sealed, ${to} opened (throwaway)`);
      // Tampered: a flipped byte in either KEM half.
      for (const index of [3, 1100]) {
        const ct = pqc.b64(box.ct);
        ct[index] ^= 1;
        const spoilt = { ...box, ct: btoa(String.fromCharCode(...ct)) };
        const refused = await (await pqc.sealers[to].recipientFromSeed(kept.seed)).open(spoilt, "bulwark-app-lock-seal-v2").then(() => false, () => true);
        if (!refused) out.push(`${from} sealed, ${to} opened a box with byte ${index} flipped`);
      }

      const secret = crypto.getRandomValues(new Uint8Array(64));
      const message = new TextEncoder().encode("bundle");
      const signer = pqc.compositeForKnownAnswers(pqc.halves[from]);
      const verifier = pqc.compositeForKnownAnswers(pqc.halves[to]);
      const publicKey = await verifier.publicKey(secret);
      if (pqc.toHex(publicKey) !== pqc.toHex(await signer.publicKey(secret))) out.push(`${from} and ${to} derive different public keys`);
      const ctx = new TextEncoder().encode("bulwark-plugin-bundle-v1");
      const signature = await signer.sign(secret, message, ctx);
      if (!(await verifier.verify(publicKey, message, signature, ctx))) out.push(`${from} signed, ${to} refused`);
      const noMlDsa = new Uint8Array(signature);
      noMlDsa.fill(0, 0, 3309);
      if (await verifier.verify(publicKey, message, noMlDsa, ctx)) out.push(`${to} accepted the Ed25519 half alone`);
      const noEd = new Uint8Array(signature);
      noEd.fill(0, 3309);
      if (await verifier.verify(publicKey, message, noEd, ctx)) out.push(`${to} accepted the ML-DSA half alone`);
    }
    // Every signature WebCrypto's Ed25519 makes passes the strict rule.
    for (let i = 0; i < 100; i += 1) {
      const secret = crypto.getRandomValues(new Uint8Array(32));
      const message = crypto.getRandomValues(new Uint8Array(i));
      const signature = await pqc.halves.native.ed25519.sign(secret, message, new Uint8Array(0));
      const publicKey = await pqc.halves.native.ed25519.publicKey(secret);
      if (!(await pqc.halves.noble.ed25519.verify(publicKey, message, signature, new Uint8Array(0)))) out.push(`native Ed25519 signature ${i} refused by the strict rule`);
    }
    return out;
  });
  expect(failures).toEqual([]);
});

test("the window handover works between this build and the one before, both ways", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { popout, popoutBefore } = window.pqc;
    const credentials = { activeAccountId: "a", sessions: [{ accountId: "a", authHeader: "Bearer x" }] };
    const clone = <T,>(value: T): T => structuredClone(value);
    const asker = await popout.createSessionOpener();
    const both = clone(await popout.sealFor(clone(asker.publicKey), credentials)) as { v?: number };
    const oldAsker = await popoutBefore.createSessionOpener();
    const toOld = clone(await popout.sealFor(clone(oldAsker.publicKey), credentials));
    const fromOld = clone(await popoutBefore.sealFor(clone(asker.publicKey), credentials));
    return {
      bothNew: { version: both.v ?? null, opened: await asker.open(both as never) },
      oldAsks: { opened: await oldAsker.open(toOld as never) },
      newAsks: { opened: await asker.open(fromOld as never) },
    };
  });
  expect(result.bothNew.version).toBe(2);
  expect(result.bothNew.opened).toEqual({ activeAccountId: "a", sessions: [{ accountId: "a", authHeader: "Bearer x" }] });
  expect(result.oldAsks.opened).toEqual(result.bothNew.opened);
  expect(result.newAsks.opened).toEqual(result.bothNew.opened);
});

test("two tabs locking at once keep exactly one copy of each stored value, and every draft", async ({ context, browserName }) => {
  const [one, two] = [await context.newPage(), await context.newPage()];
  await open(one);
  await open(two);
  const raw = await one.evaluate(async () => {
    const { appLock } = window.pqc;
    await appLock.vault.deleteVault();
    await appLock.preloadSealing();
    return Array.from(await appLock.vault.createVault("correct-pin"));
  });
  // Tab two without the X-Wing code half the time: its rows go to the other store.
  const seal = (page: Page, tab: string, round: number) => page.evaluate(async ({ tab, round }) => {
    const { appLock } = window.pqc;
    const pqc = round % 2 === 0 || tab === "one" ? await appLock.preloadSealing() : null;
    await Promise.all([
      appLock.vault.sealLocal("notification-center", JSON.stringify([tab, round]), pqc),
      appLock.vault.sealLocal("contact-storage", JSON.stringify([tab, round]), pqc),
      appLock.vault.sealDraft({ tab, round }, pqc),
    ]);
  }, { tab, round });
  // Odd rounds cross the two stores; the last round (even) seals both with X-Wing.
  const rounds = 13;
  // After every round: each stored value still has a copy, and no more than one per store.
  const copies = () => one.evaluate(async () => {
    const read = (name: string, store: string) => new Promise<Array<{ local?: string }>>((resolve) => {
      const opened = indexedDB.open(name);
      opened.onsuccess = () => {
        const request = opened.result.transaction(store, "readonly").objectStore(store).getAll();
        request.onsuccess = () => {
          opened.result.close();
          resolve(request.result);
        };
      };
    });
    const rows = [...(await read("bulwark-app-lock", "sealed")), ...(await read("bulwark-app-lock-xwing", "rows"))];
    return ["notification-center", "contact-storage"].map((key) => rows.filter((row) => row.local === key).length);
  });
  for (let round = 0; round < rounds; round += 1) {
    await Promise.all([seal(one, "one", round), seal(two, "two", round)]);
    for (const count of await copies()) {
      expect(count, `round ${round}`).toBeGreaterThanOrEqual(1);
      expect(count, `round ${round}`).toBeLessThanOrEqual(2);
    }
  }
  const opened = await one.evaluate(async (raw) => {
    const { appLock } = window.pqc;
    const key = await appLock.importLockKey(Uint8Array.from(raw));
    return { local: await appLock.vault.openSealedLocal(key), drafts: await appLock.vault.openSealedDrafts(key) };
  }, raw);
  expect(opened.local.map(([name]) => name).sort()).toEqual(["contact-storage", "notification-center"]);
  for (const [, value] of opened.local) expect(JSON.parse(value)[1]).toBe(rounds - 1);
  expect(opened.drafts).toHaveLength(rounds * 2);
  console.log(`two tabs (${browserName}): ${rounds} rounds, one copy per stored value, ${opened.drafts.length} drafts`);
});

test("the vault lock: a lock-time seal doesn't wait for it, and a tab that closes holding it lets it go", async ({ context }) => {
  const [one, two] = [await context.newPage(), await context.newPage()];
  await open(one);
  await open(two);
  // Tab two takes the vault lock and never lets go by itself.
  await two.evaluate(() => {
    void navigator.locks.request("bulwark-app-lock-vault", () => new Promise(() => {}));
  });
  await two.waitForFunction(async () => ((await navigator.locks.query()).held ?? []).some((lock) => lock.name === "bulwark-app-lock-vault"));
  const order = await one.evaluate(async () => {
    const { appLock } = window.pqc;
    const events: string[] = [];
    const waiting = appLock.withVaultLock(async () => {
      events.push("change ran");
    });
    await appLock.withVaultLockIfFree(async () => {
      events.push("seal ran");
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    events.push("300 ms later");
    (window as unknown as { waiting: Promise<void> }).waiting = waiting;
    return events;
  });
  expect(order).toEqual(["seal ran", "300 ms later"]);
  await two.close();
  const after = await one.evaluate(async () => {
    await (window as unknown as { waiting: Promise<void> }).waiting;
    return ((await navigator.locks.query()).held ?? []).filter((lock) => lock.name === "bulwark-app-lock-vault").length;
  });
  expect(after).toBe(0);
});

test("timings at a throttled CPU (printed)", async ({ page, browserName }, testInfo) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  test.setTimeout(300_000);
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  const rows: Record<string, Record<string, number>> = {};
  for (const rate of [1, 4, 6]) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    rows[`${rate}x`] = await page.evaluate(async () => {
      const { pqc } = window;
      const plain = new TextEncoder().encode(JSON.stringify({ sessions: [{ accountId: "a", authHeader: "Bearer " + "x".repeat(900) }] }));
      const out: Record<string, number> = {};
      for (const name of ["noble", "native"] as const) {
        const sealer = pqc.sealers[name];
        const kept = await sealer.generateSealingKey();
        const recipient = await sealer.recipientFromSeed(kept.seed);
        const box = await sealer.seal(kept.publicKey, "bulwark-popout-seal-v2", plain);
        out[`${name} X-Wing keygen`] = await pqc.time(15, () => sealer.createRecipient());
        out[`${name} seal (encapsulate + HKDF + AES-GCM)`] = await pqc.time(15, () => sealer.seal(kept.publicKey, "bulwark-popout-seal-v2", plain));
        out[`${name} open (decapsulate + HKDF + AES-GCM)`] = await pqc.time(15, () => recipient.open(box, "bulwark-popout-seal-v2"));
        out[`${name} open from a stored seed`] = await pqc.time(15, async () => (await sealer.recipientFromSeed(kept.seed)).open(box, "bulwark-popout-seal-v2"));
        const scheme = pqc.compositeForKnownAnswers(pqc.halves[name]);
        const secret = crypto.getRandomValues(new Uint8Array(64));
        const publicKey = await scheme.publicKey(secret);
        const ctx = new TextEncoder().encode("bulwark-plugin-bundle-v1");
        const signature = await scheme.sign(secret, plain, ctx);
        out[`${name} composite sign`] = await pqc.time(10, () => scheme.sign(secret, plain, ctx));
        out[`${name} composite verify`] = await pqc.time(15, () => scheme.verify(publicKey, plain, signature, ctx));
      }
      // The window handover as a pop-out runs it with the browser's own choice of implementation.
      out["handover: request keys (P-256 + X-Wing)"] = await pqc.time(15, () => pqc.popout.createSessionOpener());
      const asker = await pqc.popout.createSessionOpener();
      const answer = (await pqc.popout.sealFor(asker.publicKey, { s: "x".repeat(900) }))!;
      out["handover: answer (seal)"] = await pqc.time(15, () => pqc.popout.sealFor(asker.publicKey, { s: "x".repeat(900) }));
      out["handover: open the answer"] = await pqc.time(15, () => asker.open(answer));
      out["before X-Wing, handover: request keys (P-256)"] = await pqc.time(15, () => pqc.popoutBefore.createSessionOpener());
      return out;
    });
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const table = JSON.stringify(rows, null, 2);
  console.log(`pqc timings, median ms (${browserName} ${page.context().browser()?.version()}):\n${table}`);
  await testInfo.attach("pqc-timings.json", { body: table, contentType: "application/json" });
  // Sanity only, far above anything expected: a slowdown this large means something broke.
  expect(rows["4x"]["noble seal (encapsulate + HKDF + AES-GCM)"]).toBeLessThan(500);
});

/**
 * The server's signer (pqc-browser.signer.ts), bundled for Node and loaded
 * here with its keys in a temporary admin config dir.
 */
async function serverSigner(dir: string): Promise<typeof import("./pqc-browser.signer")> {
  const result = await build({
    entryPoints: [join(root, "scripts", "perf-guard", "pqc-browser.signer.ts")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "node22",
    tsconfig: join(root, "tsconfig.json"),
    logLevel: "silent",
  });
  const file = join(dir, "signer.cjs");
  writeFileSync(file, result.outputFiles[0].text);
  process.env.ADMIN_CONFIG_DIR = join(dir, "config");
  process.env.ADMIN_STATE_DIR = join(dir, "state");
  process.env.PLUGIN_SIGNING_KEY_FILE = "";
  process.env.PLUGIN_SIGNING_PQ_KEY_FILE = "";
  return createRequire(file)(file);
}

// What a privileged frame on the plugin origin runs before it runs a bundle
// (lib/plugin-sandbox/frame-bundle-check.ts), against the statement and
// signature the server makes for it: native ML-DSA in Chromium, noble in
// Firefox (PQC_BROWSERS=firefox) and WebKit.
test("a privileged frame takes the server's signature of its bundle, and refuses one for other code", async ({ page, browserName }) => {
  const dir = mkdtempSync(join(tmpdir(), "pqc-frame-"));
  try {
    const signer = await serverSigner(dir);
    const code = "module.exports = { activate() {} };";
    const plugin = { id: "vault", version: "1.0.0" };
    const statement = (bundleHash: string) => signer.statementText({ ...plugin, bundleHash, tier: "privileged", permissions: ["crypto:full"] });
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    const good = (await signer.signStatementHybrid(statement(sha256(code)), "frame"))!;
    const otherCode = (await signer.signStatementHybrid(statement(sha256(`${code};`)), "frame"))!;
    // The same statement signed for the install: context separation, in the browser's verifier.
    const forInstall = (await signer.signStatementHybrid(statement(sha256(code)), "install"))!;
    const meta = JSON.stringify(await signer.getFrameKey());
    expect(good.alg).toBe("mldsa65-ed25519");

    // One byte flipped in each half of the signature: only the verifier itself can refuse these.
    const flipped = (index: number) => {
      const bytes = Buffer.from(good.signature, "base64");
      bytes[index] ^= 0x01;
      return { ...good, signature: bytes.toString("base64") };
    };

    await open(page);
    const result = await page.evaluate(async ({ code, plugin, good, otherCode, forInstall, mldsaFlipped, edFlipped, meta }) => {
      const run = (signatures: unknown[]) => window.pqc.frameCheck(code, signatures as never, meta, plugin).then(() => "ran", (err: Error) => err.message);
      const edited = { ...good, statement: (good.statement ?? "").replace(/"bundleHash":"[0-9a-f]{64}"/, `"bundleHash":"${"0".repeat(64)}"`) };
      const halves = await window.pqc.loadCompositeHalves();
      return {
        mldsa: halves.mldsa.implementation,
        good: await run([good]),
        otherCode: await run([otherCode]),
        edited: await run([edited]),
        forInstall: await run([forInstall]),
        mldsaFlipped: await run([mldsaFlipped]),
        edFlipped: await run([edFlipped]),
      };
    }, { code, plugin, good, otherCode, forInstall, mldsaFlipped: flipped(100), edFlipped: flipped(3340), meta });
    // Which ML-DSA the check ran: the browser's own in Chromium, noble in Firefox.
    if (browserName === "chromium") expect(result.mldsa).toBe("native");
    if (browserName === "firefox") expect(result.mldsa).toBe("noble");
    expect(result.good).toBe("ran");
    for (const refused of [result.otherCode, result.edited, result.forInstall, result.mldsaFlipped, result.edFlipped]) {
      expect(refused).toMatch(/not the one the server signed/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
