/**
 * @module core/sentry/instrument
 *
 * Integrates Sentry instrumentation and release diagnostics for Instrument.
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as SentryModuleTypes from "@sentry/node";
import { findPmPackageRootFromPath, resolvePmCliVersion } from "../packages/root.js";
import { resolveTelemetryEnvironmentPolicy, resolveTelemetrySourceAttribution } from "../telemetry/policy.js";
import { redactUrlCredentialsInText } from "../shared/url-credentials.js";
import { isPmCliExpectedError } from "../../sdk/errors.js";
import { crashReportErrorContext, omitEmbeddedPmCliErrorDetails } from "../shared/error-details.js";
import { scrubInlineSensitiveAssignments, SENSITIVE_KEY_PATTERN } from "./sensitive-assignments.js";

const OPT_OUT_VALUES = new Set(["1", "true", "yes", "on"]);

/** Keep hard consent opt-outs and Vitest isolation ahead of loading the Sentry SDK. */
function isSentryDisabled(): boolean {
  if (
    OPT_OUT_VALUES.has(
      (process.env.PM_SENTRY_DISABLED ?? "").trim().toLowerCase(),
    )
  )
    return true;
  if (resolveTelemetryEnvironmentPolicy().telemetry_disabled) return true;
  if (
    typeof process.env.VITEST === "string" ||
    typeof process.env.VITEST_WORKER_ID === "string"
  ) return true;
  return false;
}

const ABSOLUTE_PATH_TOKEN_RE = /(^|[\s"'`(=])\/(?:[^\s"'`),;]+)/g;
const FILE_URL_PATH_RE = /file:\/\/\/?[^\s"'`),;]+/giu;
/** A path with a drive, in either spelling: Node writes C:/ in the frames of an ES module. A scheme such as https:// is none. */
const WINDOWS_PATH_TOKEN_RE = /\b[A-Za-z]:(?:\\|\/(?!\/))[^\s"'`),;]+/g;
const PRIVATE_IP_RE =
  /\b(?:10\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)|172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)|192\.168\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.(?:25[0-5]|2[0-4]\d|[01]?\d?\d))\b/g;
const PATH_FIELD_KEY_PATTERN =
  /(?:^|[_-])(path|filename|file|module|cwd|dir|directory|location|source|script)s?$/i;
/**
 * Upper bound on {@link KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS}. Enforced by a
 * governance test so the allowlist cannot silently accumulate stale filters.
 */
const MAX_KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS = 15;
/**
 * Substrings (lowercased) of console output that first-party example
 * extensions emit at activation. Matching events/breadcrumbs are confirmed
 * false-positives and are dropped before they reach Sentry.
 *
 * Policy: add a pattern only when a marketplace-shipped extension generates
 * confirmed false-positive console captures, and remove it when that extension
 * leaves the ecosystem. The list is capped at
 * {@link MAX_KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS} to keep the filter bounded
 * and prevent stale entries from masking genuine errors.
 */
const KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS = [
  "[starter-extension] activating",
  "[starter-extension] all 8 capabilities registered.",
  "[starter-extension] commands:",
  "[starter] preflight check for workspace",
  "[starter] output_format service override active",
  "[pm-ext-ts-starter] activating",
  "[pm-ext-ts-starter] all capabilities registered.",
  "run `pm init` first to initialise a pm workspace",
] as const;

function looksLikeFilesystemPath(value: string): boolean {
  const normalized = value.trim();
  if (normalized.length === 0) {
    return false;
  }
  if (normalized.startsWith("/") || normalized.startsWith("file://")) {
    return true;
  }
  if (/^[A-Za-z]:(?:\\|\/(?!\/))/u.test(normalized) || normalized.startsWith("\\\\")) {
    return true;
  }
  return normalized.includes("/home/");
}

function scrubString(value: string, keyHint?: string): string {
  if (
    keyHint &&
    PATH_FIELD_KEY_PATTERN.test(keyHint) &&
    looksLikeFilesystemPath(value)
  ) {
    return "[scrubbed_path]";
  }
  const scrubbed = scrubInlineSensitiveAssignments(redactUrlCredentialsInText(value))
    .replaceAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[scrubbed_email]")
    .replaceAll(/bearer\s+[a-z0-9._=-]+/giu, "bearer [scrubbed]")
    .replaceAll(/sntr[ysu]_[A-Za-z0-9_-]+/g, "[scrubbed_sentry_token]")
    .replaceAll(PRIVATE_IP_RE, "[scrubbed_ip]")
    .replaceAll(FILE_URL_PATH_RE, "[scrubbed_path]")
    .replaceAll(WINDOWS_PATH_TOKEN_RE, "[scrubbed_path]")
    .replaceAll(
      ABSOLUTE_PATH_TOKEN_RE,
      (_match: string, prefix: string) => `${prefix}[scrubbed_path]`,
    );
  if (looksLikeFilesystemPath(scrubbed)) {
    return "[scrubbed_path]";
  }
  return scrubbed;
}

function scrubEventData(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEY_PATTERN.test(key) || key.startsWith("sentry.message.parameter.")) {
      result[key] = "[scrubbed]";
    } else if (typeof value === "string") {
      result[key] = scrubString(value, key);
    } else if (Array.isArray(value)) {
      result[key] = value.map((entry) => {
        if (typeof entry === "string") {
          return scrubString(entry, key);
        }
        if (entry && typeof entry === "object") {
          return scrubEventData(entry as Record<string, unknown>);
        }
        return entry;
      });
    } else if (value && typeof value === "object") {
      result[key] = scrubEventData(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/** Files of the installed package whose names say nothing about the user; no name leads out of these folders. */
const PACKAGED_FILE = /^(?:dist|node_modules)\/(?!(?:.*\/)?\.{1,2}(?:\/|$))[\w@+./-]+$/u;

/** A module is loaded with whatever the importer puts behind its address, so that is dropped. */
function withoutUrlSuffix(value: string): string {
  return value.replace(/[?#].*$/su, "");
}

/** Spell a path or address as the stack parser of Sentry does: without the scheme, and decoded as far as decodeURI goes. */
function sentrySpelling(value: string): string {
  const bare = value.replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/u, "");
  try {
    return decodeURI(bare);
  } catch {
    return bare;
  }
}

/**
 * The place of a file inside a package, or undefined when the package has no such
 * file. The folder is compared in the spellings a runtime and Sentry give it, and
 * no other name is decoded. Two folders can share a spelling, so the file has to exist.
 */
function packagedFile(root: string, value: string): string | undefined {
  const [folder, name] = [root, value].map((entry) => entry.split(path.sep).join("/")) as [string, string];
  const address = pathToFileURL(root).href;
  for (const spelling of new Set([folder, address, sentrySpelling(folder), sentrySpelling(address)])) {
    if (!name.startsWith(`${spelling}/`)) continue;
    const inside = withoutUrlSuffix(name.slice(spelling.length + 1));
    if (PACKAGED_FILE.test(inside) && existsSync(path.join(root, inside))) return inside;
  }
  return undefined;
}

/** The package of pm this module belongs to; none where an application bundles the SDK, whatever address it gives the module. */
function ownPackageRoot(): string | undefined {
  try {
    return findPmPackageRootFromPath(fileURLToPath(import.meta.url));
  } catch {
    return undefined;
  }
}

/**
 * Name a file of pm itself by its place in the package, without the folders the
 * package was installed below. The name is the same in a stack frame and in the
 * debug images, which is how Sentry finds the source map (pm-sentry-symbolication).
 * Any other name with a separator is scrubbed, whatever it looks like: Sentry has
 * taken the scheme off by then, so a network share reads like a relative path.
 */
function scrubSourceFile(value: string, key: string): string {
  const root = ownPackageRoot();
  const inside = root === undefined ? undefined : packagedFile(root, value);
  if (inside !== undefined) return `app:///${inside}`;
  const address = withoutUrlSuffix(value);
  return /[\\/]/u.test(address) && !/^(?:node:|app:\/\/\/)/u.test(address) ? "[scrubbed_path]" : scrubString(address, key);
}

/** Scrub the images that tell Sentry which source map belongs to which file. */
function scrubDebugImages(event: { debug_meta?: { images?: unknown[] } }): void {
  for (const image of (event.debug_meta?.images ?? []) as Array<Record<string, unknown>>) {
    if (typeof image.code_file === "string") image.code_file = scrubSourceFile(image.code_file, "file");
  }
}

function scrubStackFrame(frame: Record<string, unknown>): void {
  for (const key of ["filename", "absPath", "abs_path"]) {
    const rawValue = frame[key];
    if (typeof rawValue === "string") frame[key] = scrubSourceFile(rawValue, "filename");
  }
  if (typeof frame.module === "string") frame.module = scrubString(withoutUrlSuffix(frame.module), "module");
  const contextLine = frame.context_line;
  if (typeof contextLine === "string") {
    frame.context_line = scrubString(contextLine, "context_line");
  }
  for (const key of ["pre_context", "post_context"]) {
    const context = frame[key];
    if (!Array.isArray(context)) {
      continue;
    }
    frame[key] = context.map((entry) =>
      typeof entry === "string" ? scrubString(entry, key) : entry,
    );
  }
  if (frame.vars && typeof frame.vars === "object") {
    frame.vars = scrubEventData(frame.vars as Record<string, unknown>);
  }
  if (frame.data && typeof frame.data === "object") {
    frame.data = scrubEventData(frame.data as Record<string, unknown>);
  }
}

/** Shape of the lazily loaded @sentry/node module, so tests can inject a stand-in loader. */
export type SentryLike = typeof SentryModuleTypes;
type NodeOptions = SentryModuleTypes.NodeOptions;
type SentryEnvelope = Parameters<SentryModuleTypes.NodeClient["sendEnvelope"]>[0];
type LogEnvelopeItem = Extract<SentryEnvelope[1][number], [{ type: "log" }, unknown]>;

const requireFromInstrument = createRequire(import.meta.url);
const defaultSentryLoader = (): SentryLike =>
  requireFromInstrument("@sentry/node") as SentryLike;

let _sentry: SentryLike | undefined;
let _initDone = false;
let _loadSentry = defaultSentryLoader;

const PM_CLI_SENTRY_DSN =
  "https://bf7ad2ec76c0051c2ee94e48e8bd6868@o4510603477712896.ingest.de.sentry.io/4511316775338064";

function hasPmCliErrorPrefix(value: string): boolean {
  return /^\s*PmCliError:/.test(value);
}

function isKnownNoisyConsoleMessage(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }
  return KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS.some((pattern) =>
    normalized.includes(pattern),
  );
}

function isKnownNoisyConsoleEvent(event: {
  logger?: string;
  message?: string;
  exception?: { values?: Array<{ value?: string }> };
}): boolean {
  if (event.logger !== "console") {
    return false;
  }
  if (
    typeof event.message === "string" &&
    isKnownNoisyConsoleMessage(event.message)
  ) {
    return true;
  }
  return (
    Array.isArray(event.exception?.values) &&
    event.exception.values.some(
      (entry) =>
        typeof entry.value === "string" &&
        isKnownNoisyConsoleMessage(entry.value),
    )
  );
}

/** Detect handled Node listener-pressure warnings captured through console stderr. */
function isNodeRuntimeWarningEvent(event: {
  logger?: string;
  message?: string;
  exception?: { values?: Array<{ value?: string }> };
}): boolean {
  if (event.logger !== "console") return false;
  const isRuntimeWarning = (value: unknown): boolean =>
    typeof value === "string" &&
    /^\(node:\d+\) MaxListenersExceededWarning: Possible EventEmitter memory leak detected\./.test(
      value,
    );
  if (isRuntimeWarning(event.message)) return true;
  return (
    Array.isArray(event.exception?.values) &&
    event.exception.values.some((entry) => isRuntimeWarning(entry.value))
  );
}

function isExpectedCliErrorEvent(event: {
  exception?: { values?: Array<{ type?: string; value?: string }> };
  message?: string;
  extra?: Record<string, unknown>;
  logger?: string;
}, originalException?: unknown): boolean {
  if (originalException instanceof Error) return isPmCliExpectedError(originalException);
  if (event.exception?.values?.some((ex) => ex.type === "PmCliError"))
    return true;

  if (
    event.exception?.values?.some(
      (ex) => typeof ex.value === "string" && hasPmCliErrorPrefix(ex.value),
    )
  )
    return true;

  if (
    event.logger === "console" &&
    typeof event.message === "string" &&
    hasPmCliErrorPrefix(event.message)
  )
    return true;

  return false;
}

function isPmCliErrorBreadcrumb(breadcrumb: {
  category?: string;
  message?: string;
}): boolean {
  return (
    breadcrumb.category === "console" &&
    typeof breadcrumb.message === "string" &&
    hasPmCliErrorPrefix(breadcrumb.message)
  );
}

function isKnownNoisyConsoleBreadcrumb(breadcrumb: {
  category?: string;
  message?: string;
}): boolean {
  return (
    breadcrumb.category === "console" &&
    typeof breadcrumb.message === "string" &&
    isKnownNoisyConsoleMessage(breadcrumb.message)
  );
}

function resolveCliVersion(): string {
  return resolvePmCliVersion(import.meta.url, ["../../.."]) ?? "0.0.0";
}

function resolveEnvironment(): string {
  const explicit = process.env.SENTRY_ENVIRONMENT?.trim();
  if (explicit && explicit.length > 0) return explicit;
  if (
    process.env.VITEST ||
    process.env.VITEST_WORKER_ID ||
    process.env.NODE_ENV === "test"
  )
    return "test";
  if (process.env.CI) return "ci";
  const source = resolveTelemetrySourceAttribution().source_context;
  return source === "user" ? "production" : source;
}

const DEFAULT_TRACES_SAMPLE_RATE = 0.2;

/**
 * Resolves the Sentry performance-tracing sample rate, honouring the standard
 * `SENTRY_TRACES_SAMPLE_RATE` env var when it parses to a fraction in `[0, 1]`.
 *
 * The default (20%) keeps span volume modest for a low-frequency developer CLI
 * while leaving an operational lever for full-trace performance debugging
 * (`SENTRY_TRACES_SAMPLE_RATE=1`) or fully disabling traces (`=0`). Unset,
 * non-numeric, or out-of-range values fall back to the default with no
 * behaviour change for existing installs.
 */
function resolveTracesSampleRate(): number {
  const raw = process.env.SENTRY_TRACES_SAMPLE_RATE?.trim();
  if (!raw) return DEFAULT_TRACES_SAMPLE_RATE;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_TRACES_SAMPLE_RATE;
  }
  return parsed;
}

function scrubSentryExceptionValues(event: {
  exception?: {
    values?: Array<{ value?: string; stacktrace?: { frames?: unknown[] } }>;
  };
}): void {
  if (!event.exception?.values) {
    return;
  }
  for (const exception of event.exception.values) {
    if (exception.value) {
      exception.value = scrubString(exception.value, "value");
    }
    if (exception.stacktrace?.frames) {
      for (const frame of exception.stacktrace.frames) {
        scrubStackFrame(frame as Record<string, unknown>);
      }
    }
  }
}

function scrubSentryBreadcrumbs(event: {
  breadcrumbs?: Array<{ message?: string; data?: unknown }>;
}): void {
  if (!event.breadcrumbs) {
    return;
  }
  for (const breadcrumb of event.breadcrumbs) {
    if (breadcrumb.message) {
      breadcrumb.message = scrubString(breadcrumb.message);
    }
    if (breadcrumb.data && typeof breadcrumb.data === "object") {
      breadcrumb.data = scrubEventData(
        breadcrumb.data as Record<string, unknown>,
      );
    }
  }
}

function scrubSentryContexts(event: {
  contexts?: Record<string, unknown>;
}): void {
  if (!event.contexts) {
    return;
  }
  for (const [ctxKey, ctx] of Object.entries(event.contexts)) {
    if (ctx && typeof ctx === "object") {
      event.contexts[ctxKey] = scrubEventData(ctx as Record<string, unknown>);
    }
  }
}

function scrubSentryRecordField(event: object, key: string): void {
  const target = event as Record<string, unknown>;
  const value = target[key];
  if (value && typeof value === "object") {
    target[key] = scrubEventData(value as Record<string, unknown>);
  }
}

/** Resolve command environments consistently for event tags and log attributes. */
function sourceContextEnvironment(source: unknown): string | undefined {
  if (process.env.SENTRY_ENVIRONMENT?.trim()) return undefined;
  if (source === "automation" || source === "test" || source === "dogfood" || source === "user") return source === "user" ? "production" : source;
  return undefined;
}

/** Apply command attribution after scope tags merge, preserving explicit environment configuration. */
function applySourceContextEnvironment(event: { environment?: string; tags?: Record<string, unknown> }): void {
  const environment = sourceContextEnvironment(event.tags?.["pm.source_context"]);
  if (environment) event.environment = environment;
}

/**
 * Error-data contexts, console-capture arguments and breadcrumbs serialize an
 * error's own properties, including a typed `context`; producer-owned
 * diagnostics never leave the process (GH-1631).
 */
function omitProducerDiagnostics(event: { contexts?: unknown; extra?: unknown; breadcrumbs?: unknown }, originalException?: unknown): void {
  // Our own capture already reduced error_context to safe primitives; keep that projection.
  const ownErrorContext = readOwnErrorContextExtra(event.extra);
  // Every serialized copy is discarded first: its serializer may have moved diagnostics under any key.
  omitEmbeddedPmCliErrorDetails([event.contexts, event.extra, event.breadcrumbs]);
  rebuildErrorDataContexts(event.contexts, originalException);
  if (ownErrorContext !== undefined) (event.extra as Record<string, unknown>).error_context = crashReportErrorContext(ownErrorContext);
}

/** The error_context extra that sentryCaptureCliError attached, if any. */
function readOwnErrorContextExtra(extra: unknown): unknown {
  if (typeof extra !== "object" || extra === null || !Object.hasOwn(extra, "error_context")) return undefined;
  return (extra as Record<string, unknown>).error_context;
}

/**
 * The error-data integration serializes an error's own properties (through
 * any error- or context-level toJSON) before this hook runs, so serialized
 * siblings of `context` can carry diagnostics too. Every entry that the
 * integration keyed by the exception's name, and every entry carrying a
 * `context`, is replaced whole by a projection rebuilt from the original
 * exception: its own top-level primitive fields plus a safe `context`.
 */
function rebuildErrorDataContexts(contexts: unknown, originalException: unknown): void {
  if (typeof contexts !== "object" || contexts === null || typeof originalException !== "object" || originalException === null) return;
  const record = contexts as Record<string, unknown>;
  const keys = new Set(errorDataContextKeys(originalException));
  const rebuilt = safeErrorDataEntry(originalException);
  for (const [key, entry] of Object.entries(record)) {
    if (keys.has(key) || (typeof entry === "object" && entry !== null && Object.hasOwn(entry, "context"))) {
      record[key] = rebuilt ?? {};
    }
  }
}

/** Keys the error-data integration may have used for this exception (its name and constructor name). */
function errorDataContextKeys(error: object): string[] {
  try {
    const candidates = [(error as { name?: unknown }).name, (error as { constructor?: { name?: unknown } }).constructor?.name];
    return candidates.filter((candidate): candidate is string => typeof candidate === "string" && candidate.length > 0);
  } catch {
    return [];
  }
}

/** The error's own primitive fields plus its own context, both reduced to the crash-report form; undefined when uninspectable. */
function safeErrorDataEntry(error: object): Record<string, unknown> | undefined {
  try {
    const entry = crashReportErrorContext(error);
    const context = Object.getOwnPropertyDescriptor(error, "context");
    if (context !== undefined && "value" in context) entry.context = crashReportErrorContext(context.value);
    return entry;
  } catch {
    return undefined;
  }
}

const beforeSend: NonNullable<NodeOptions["beforeSend"]> = (event, hint) => {
  if (isExpectedCliErrorEvent(event, hint?.originalException) || isKnownNoisyConsoleEvent(event)) return null;
  omitProducerDiagnostics(event, hint?.originalException);
  applySourceContextEnvironment(event);
  if (isNodeRuntimeWarningEvent(event)) {
    event.level = "warning";
    event.tags = {
      ...event.tags,
      "pm.diagnostic_class": "node_runtime_warning",
    };
  }
  if (event.message) event.message = scrubString(event.message, "message");
  if (event.transaction) event.transaction = scrubString(event.transaction, "transaction");
  scrubSentryExceptionValues(event);
  scrubDebugImages(event);
  scrubSentryBreadcrumbs(event);
  scrubSentryRecordField(event, "extra");
  scrubSentryContexts(event);
  for (const key of ["request", "user", "tags"]) scrubSentryRecordField(event, key);
  return event;
};

const beforeSendTransaction: NonNullable<NodeOptions["beforeSendTransaction"]> = (event) => {
  omitProducerDiagnostics(event);
  applySourceContextEnvironment(event);
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.filter(
      (breadcrumb) => !isPmCliErrorBreadcrumb(breadcrumb) && !isKnownNoisyConsoleBreadcrumb(breadcrumb),
    );
    scrubSentryBreadcrumbs(event);
  }
  scrubSentryContexts(event);
  return event;
};

/** Scrub streamed spans before each completed observation leaves the process. */
const beforeSendSpan: Parameters<SentryLike["withStreamedSpan"]>[0] = (span) => {
  return scrubEventData(span as unknown as Record<string, unknown>) as unknown as typeof span;
};

/** Apply the same privacy boundary to usage logs, which bypass event hooks. */
const beforeSendLog: NonNullable<NodeOptions["beforeSendLog"]> = (log) => {
  log.message = scrubString(log.message);
  if (log.attributes) {
    const environment = sourceContextEnvironment(log.attributes["pm.source_context"]);
    if (environment) log.attributes["sentry.environment"] = environment;
    log.attributes = scrubEventData(log.attributes) as typeof log.attributes;
  }
  return log;
};

/** Attribute serialized log environments after the SDK merges scope attributes. */
function applySerializedLogEnvironment(attributes: NonNullable<LogEnvelopeItem[1]["items"][number]["attributes"]>): void {
  const environment = sourceContextEnvironment(attributes["pm.source_context"]?.value);
  if (environment) attributes["sentry.environment"] = { type: "string", value: environment };
}

/** Scrub complete serialized logs after the SDK merges scope attributes. */
function scrubSentryLogEnvelope(envelope: SentryEnvelope): void {
  for (const item of envelope[1]) {
    if (item[0].type !== "log") continue;
    for (const log of (item as LogEnvelopeItem)[1].items) {
      log.body = scrubString(log.body);
      const attributes = log.attributes;
      if (!attributes) continue;
      applySerializedLogEnvironment(attributes);
      for (const [key, attribute] of Object.entries(attributes)) {
        const value = scrubEventData({ [key]: attribute.value })[key];
        if (typeof value === "string") attributes[key] = { type: "string", value };
      }
    }
  }
}

const beforeBreadcrumb: NonNullable<NodeOptions["beforeBreadcrumb"]> = (breadcrumb) => {
  if (isPmCliErrorBreadcrumb(breadcrumb) || isKnownNoisyConsoleBreadcrumb(breadcrumb)) return null;
  if (breadcrumb.message) breadcrumb.message = scrubString(breadcrumb.message, "message");
  if (breadcrumb.data && typeof breadcrumb.data === "object") {
    breadcrumb.data = scrubEventData(breadcrumb.data as Record<string, unknown>);
  }
  return breadcrumb;
};

/** Implements ensure sentry init for the public runtime surface of this module. */
export async function ensureSentryInit(): Promise<SentryLike | undefined> {
  if (_initDone) return _sentry;
  _initDone = true;

  if (isSentryDisabled()) return undefined;

  const SentryModule = _loadSentry();

  const dsn = process.env.SENTRY_DSN?.trim() || PM_CLI_SENTRY_DSN;
  const release = resolveCliVersion();

  SentryModule.init({
    dsn,
    release: `pm-cli@${release}`,
    environment: resolveEnvironment(),

    tracesSampleRate: resolveTracesSampleRate(),
    enableLogs: true,
    attachStacktrace: true,
    normalizeDepth: 6,
    shutdownTimeout: 3000,
    traceLifecycle: "stream",
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      graphQL: { document: false, variables: false },
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    serverName: undefined,

    integrations: [
      SentryModule.extraErrorDataIntegration({ depth: 4, captureErrorCause: false }),
      SentryModule.captureConsoleIntegration({ levels: ["warn", "error"] }),
    ],

    initialScope: {
      tags: {
        "cli.name": "pm-cli",
        "cli.version": release,
        "runtime.node": process.version,
        "runtime.platform": process.platform,
        "runtime.arch": process.arch,
      },
    },

    beforeSend,
    beforeSendTransaction,
    beforeSendSpan: SentryModule.withStreamedSpan(beforeSendSpan),
    beforeSendLog,
    beforeBreadcrumb,
  });

  const client = SentryModule.getClient();
  if (!client) return undefined;
  // Mutable command defaults belong to the isolation scope. Initial/current
  // scope values would shadow subsequent setTag/setAttribute command updates.
  const attribution = resolveTelemetrySourceAttribution();
  SentryModule.setTags({ "pm.version": release, "pm.source_context": attribution.source_context,
    "pm.source_context_source": attribution.source_context_source });
  SentryModule.setAttribute("pm.source_context", attribution.source_context);
  client.on("beforeEnvelope", scrubSentryLogEnvelope);
  _sentry = SentryModule;
  return SentryModule;
}

/** Return tracing permission only after explicit consent, opt-in, sampling and process policy agree. */
export async function ensureSentryCommandTracing(telemetryEnabled: boolean): Promise<boolean> {
  if (telemetryEnabled !== true) return false;
  if (!OPT_OUT_VALUES.has((process.env.PM_SENTRY_TRACE_COMMANDS ?? "").trim().toLowerCase())) return false;
  if (resolveTracesSampleRate() === 0 || isSentryDisabled()) return false;
  try {
    return (await ensureSentryInit()) !== undefined;
  } catch {
    _sentry = undefined;
    return false;
  }
}

/** Implements get sentry for the public runtime surface of this module. */
export function getSentry(): SentryLike | undefined {
  return _sentry;
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  isExpectedCliErrorEvent,
  isKnownNoisyConsoleEvent,
  isNodeRuntimeWarningEvent,
  isPmCliErrorBreadcrumb,
  isKnownNoisyConsoleBreadcrumb,
  scrubString,
  scrubEventData,
  resolveTracesSampleRate,
  KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS,
  MAX_KNOWN_NOISY_CONSOLE_MESSAGE_PATTERNS,
  defaultSentryLoader,
  setSentryLoaderForTests(loader?: () => SentryLike) {
    _loadSentry = loader ?? defaultSentryLoader;
  },
  resetSentryStateForTests() {
    _sentry = undefined;
    _initDone = false;
  },
};
