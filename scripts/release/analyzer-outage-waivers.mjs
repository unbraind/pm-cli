/**
 * Declared, time-bounded analyzer outage waivers for the hosted analysis gate
 * (pm-sx9bnp). A waiver lets a release candidate pass while one named analyzer
 * posts nothing at all because its service is down. It never covers a result
 * the analyzer did post: a pending, failing or unproven status still refuses.
 *
 * The other required analyzer must have passed, and its GitHub-recorded
 * completion time must fall inside the declared outage window, so a commit
 * analyzed before the outage, or after its declared end, is never covered.
 * One waiver covers at most MAX_OUTAGE_WAIVER_DAYS of analysis before its
 * declaration and lasts at most MAX_OUTAGE_WAIVER_DAYS after it; renewing it
 * is another reviewed change. The registry follows the dependency advisory
 * waiver conventions (pm-3mdmtd): version 1, a pm item owner, a reason and
 * RFC 3339 UTC instants.
 *
 * Only node builtins may be imported here: the release readiness job runs the
 * gate from a bare checkout without installing dependencies.
 */

/** Repository-relative registry, read from the candidate commit; absent means no waivers. */
export const OUTAGE_WAIVERS_PATH = "config/hosted-analyzer-outage-waivers.json";
/** Analyzers a waiver may name. CodeFactor is never waivable: it corroborates the window. */
export const WAIVABLE_ANALYZERS = Object.freeze(["DeepScan"]);
/** The single condition a waiver covers: the analyzer posted no result for the commit. */
export const OUTAGE_WAIVER_COVERAGE = "missing_status";
/** Longest span, in whole days, on either side of a waiver's declaration. */
export const MAX_OUTAGE_WAIVER_DAYS = 7;
/** Largest number of declared waivers, expired ones included. */
export const MAX_OUTAGE_WAIVERS = 8;

const DAY_MS = 86_400_000;
const OWNER = /^pm-[a-z0-9]{1,64}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;
const REQUIRED_KEYS = [
  "analyzer",
  "covers",
  "declared_at",
  "expires_at",
  "outage_started_at",
  "owner",
  "reason",
];
const OPTIONAL_KEYS = new Set(["outage_ended_at"]);

/** Return whether a value is a plain JSON object. */
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse an RFC 3339 UTC instant that round-trips through Date, or return null. */
export function parseUtcInstant(value) {
  if (typeof value !== "string" || !INSTANT.test(value)) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19)
    ? parsed
    : null;
}

/** Return whether a waiver carries exactly the required keys plus known optional ones. */
function hasExactKeys(waiver) {
  const keys = Object.keys(waiver);
  return (
    REQUIRED_KEYS.every((key) => keys.includes(key)) &&
    keys.every((key) => REQUIRED_KEYS.includes(key) || OPTIONAL_KEYS.has(key))
  );
}

/** Return whether a waiver's non-time fields are exactly the declared shapes. */
function hasValidFields(waiver) {
  return (
    isPlainObject(waiver) &&
    hasExactKeys(waiver) &&
    WAIVABLE_ANALYZERS.includes(waiver.analyzer) &&
    waiver.covers === OUTAGE_WAIVER_COVERAGE &&
    typeof waiver.owner === "string" &&
    OWNER.test(waiver.owner) &&
    typeof waiver.reason === "string" &&
    // Count Unicode code points, not UTF-16 units, so an astral character
    // such as an emoji counts once toward the 20 to 2000 character bound.
    [...waiver.reason.trim()].length >= 20 &&
    [...waiver.reason].length <= 2000
  );
}

/**
 * Parse a waiver's instants and return them only when they are ordered
 * (start <= declaration < expiry, start < end <= expiry) and each side of the
 * declaration spans at most MAX_OUTAGE_WAIVER_DAYS.
 */
function parseWindow(waiver) {
  const startedMs = parseUtcInstant(waiver.outage_started_at);
  const declaredMs = parseUtcInstant(waiver.declared_at);
  const expiresMs = parseUtcInstant(waiver.expires_at);
  const endedMs =
    waiver.outage_ended_at === undefined
      ? expiresMs
      : parseUtcInstant(waiver.outage_ended_at);
  if ([startedMs, declaredMs, expiresMs, endedMs].includes(null)) {
    return null;
  }
  const maxSpanMs = MAX_OUTAGE_WAIVER_DAYS * DAY_MS;
  const ordered =
    startedMs <= declaredMs &&
    declaredMs < expiresMs &&
    startedMs < endedMs &&
    endedMs <= expiresMs;
  const bounded =
    declaredMs - startedMs <= maxSpanMs && expiresMs - declaredMs <= maxSpanMs;
  return ordered && bounded ? { startedMs, declaredMs, expiresMs, endedMs } : null;
}

/** Validate one declared waiver and return its parsed window, or null when malformed. */
function parseWaiver(waiver) {
  return hasValidFields(waiver) ? parseWindow(waiver) : null;
}

/** Name a waiver in findings and refusal text. */
function describeWaiver(waiver) {
  return `${waiver.analyzer} outage waiver owned by ${waiver.owner}`;
}

/** A registry file that is present but cannot be read as one unambiguous JSON value. */
export class RegistryParseRefusal {
  /** Record the refusal kind and its operator-facing detail. */
  constructor(kind, detail) {
    this.kind = kind;
    this.detail = detail;
  }
}

/**
 * Judge every declared waiver at `nowMs`. `undefined` means the file is
 * absent. Unreadable, malformed registries and waivers, expired waivers and
 * waivers declared after `nowMs` never apply; each one is a finding the
 * receipt reports, so a broken record is visible but can only make the gate
 * stricter, never looser.
 */
export function evaluateOutageWaivers(registry, nowMs) {
  if (registry === undefined) {
    return { present: false, declared: 0, live: [], findings: [] };
  }
  if (registry instanceof RegistryParseRefusal) {
    return {
      present: true,
      declared: 0,
      live: [],
      findings: [{ kind: registry.kind, detail: registry.detail }],
    };
  }
  if (
    !isPlainObject(registry) ||
    Object.keys(registry).sort().join(",") !== "version,waivers" ||
    registry.version !== 1 ||
    !Array.isArray(registry.waivers) ||
    registry.waivers.length > MAX_OUTAGE_WAIVERS
  ) {
    return {
      present: true,
      declared: 0,
      live: [],
      findings: [
        {
          kind: "invalid_registry",
          detail: `${OUTAGE_WAIVERS_PATH} must hold exactly version 1 and at most ${MAX_OUTAGE_WAIVERS} waivers.`,
        },
      ],
    };
  }
  const live = [];
  const findings = [];
  registry.waivers.forEach((waiver, index) => {
    const parsed = parseWaiver(waiver);
    if (parsed === null) {
      findings.push({
        kind: "invalid_waiver",
        index,
        detail: `Waiver ${index} in ${OUTAGE_WAIVERS_PATH} needs exactly analyzer (${WAIVABLE_ANALYZERS.join(", ")}), covers "${OUTAGE_WAIVER_COVERAGE}", a pm item owner, a reason of 20 to 2000 characters, and UTC instants with outage_started_at <= declared_at < expires_at, an optional outage_ended_at inside that window, and at most ${MAX_OUTAGE_WAIVER_DAYS} days on either side of declared_at.`,
      });
    } else if (parsed.expiresMs <= nowMs) {
      findings.push({
        kind: "expired_waiver",
        index,
        detail: `${describeWaiver(waiver)} expired at ${waiver.expires_at}; remove it from ${OUTAGE_WAIVERS_PATH}.`,
      });
    } else if (parsed.declaredMs > nowMs) {
      findings.push({
        kind: "future_declaration",
        index,
        detail: `${describeWaiver(waiver)} is declared at ${waiver.declared_at}, after this run.`,
      });
    } else {
      live.push({ waiver, ...parsed });
    }
  });
  return { present: true, declared: registry.waivers.length, live, findings };
}

const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^\s{}[\]:,"]+/gu;

/**
 * Return the first ambiguity in already-valid JSON text, or null: a member
 * name an object repeats (JSON.parse keeps the last duplicate silently, so
 * two `expires_at` members would be decided by member order), or a number
 * that is not written canonically (JSON.parse rounds `1.00000000000000001`
 * to 1, so the declared value would differ from the written one). Names
 * compare after JSON unescaping, so `"a"` and `"\u0061"` are the same name.
 */
export function findJsonAmbiguity(text) {
  const scopes = [];
  let previous = null;
  for (const [token] of text.matchAll(JSON_TOKEN)) {
    if (/^-?\d/u.test(token) && String(JSON.parse(token)) !== token) {
      return {
        kind: "non_canonical_number",
        detail: `${OUTAGE_WAIVERS_PATH} writes the number ${token} non-canonically.`,
      };
    }
    if (token === "{") {
      scopes.push(new Set());
    } else if (token === "[") {
      scopes.push(null);
    } else if (token === "}" || token === "]") {
      scopes.pop();
    } else if (token === ":") {
      const names = scopes.at(-1);
      const name = JSON.parse(previous);
      if (names.has(name)) {
        return {
          kind: "duplicate_member",
          detail: `${OUTAGE_WAIVERS_PATH} repeats the member name ${JSON.stringify(name)} in one object.`,
        };
      }
      names.add(name);
    }
    previous = token;
  }
  return null;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Parse registry bytes or text read from the candidate commit. Null (no file)
 * returns undefined. Bytes that are not strict UTF-8, text that is not JSON,
 * and JSON with a repeated member name or a non-canonical number return a
 * RegistryParseRefusal, so a lossy decode or an ambiguous record never
 * reaches validation.
 */
export function parseOutageWaiverRegistry(content) {
  if (content === null) {
    return undefined;
  }
  let text = content;
  if (typeof content !== "string") {
    try {
      text = STRICT_UTF8.decode(content);
    } catch {
      return new RegistryParseRefusal(
        "invalid_registry",
        `${OUTAGE_WAIVERS_PATH} is not valid UTF-8.`,
      );
    }
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return new RegistryParseRefusal(
      "invalid_registry",
      `${OUTAGE_WAIVERS_PATH} is not valid JSON.`,
    );
  }
  const ambiguity = findJsonAmbiguity(text);
  return ambiguity === null
    ? value
    : new RegistryParseRefusal(ambiguity.kind, ambiguity.detail);
}

/** Return the receipt projection of one applied waiver. */
function receiptWaiver(waiver) {
  return {
    owner: waiver.owner,
    reason: waiver.reason,
    covers: waiver.covers,
    outage_started_at: waiver.outage_started_at,
    outage_ended_at: waiver.outage_ended_at ?? null,
    declared_at: waiver.declared_at,
    expires_at: waiver.expires_at,
  };
}

/** Explain why no live waiver applied, for the refusal text. */
function explainUnapplied(analyzer, live, corroboration, findings) {
  const kinds = findings.map((finding) => finding.kind).join(", ");
  const named = live.filter((entry) => entry.waiver.analyzer === analyzer);
  if (named.length === 0) {
    return findings.length === 0
      ? null
      : `no ${analyzer} outage waiver is in effect (${kinds})`;
  }
  const notInEffect =
    findings.length === 0 ? "" : `; declared waivers not in effect: ${kinds}`;
  if (!corroboration.ok) {
    return `the ${analyzer} outage waiver needs a passing ${corroboration.name} result (${corroboration.reason})${notInEffect}`;
  }
  if (corroboration.completedMs === null) {
    return `the ${analyzer} outage waiver needs ${corroboration.name}'s completion time to place the analysis inside the outage window${notInEffect}`;
  }
  return `${corroboration.name} completed at ${corroboration.completedAt}, outside every live ${analyzer} outage window${notInEffect}`;
}

/**
 * Apply a live waiver to one analyzer's result. Only a result the inspector
 * marked `missing` can be waived (the gate proves the analyzer's absence from
 * fresh reads before calling this), and only when the corroborating analyzer
 * passed with a completion time inside the waiver's outage window. A result
 * that stays refused keeps its reason prefix, with the cause appended, so
 * provenance checks that match on the prefix read it unchanged.
 */
export function waiveMissingAnalyzer(analyzer, result, corroboration, outage) {
  if (result.ok || result.missing !== true) {
    return result;
  }
  const completedMs = corroboration.ok
    ? parseUtcInstant(corroboration.completedAt)
    : null;
  const match = outage.live.find(
    (entry) =>
      entry.waiver.analyzer === analyzer &&
      completedMs !== null &&
      entry.startedMs <= completedMs &&
      completedMs < entry.endedMs,
  );
  if (match !== undefined) {
    return {
      ok: true,
      analyzer: {
        state: "missing",
        waived: true,
        new_issues: null,
        waiver: receiptWaiver(match.waiver),
        corroborated_by: {
          analyzer: corroboration.name,
          completed_at: corroboration.completedAt,
        },
      },
    };
  }
  const cause = explainUnapplied(
    analyzer,
    outage.live,
    { ...corroboration, completedMs },
    outage.findings,
  );
  return cause === null
    ? result
    : { ...result, reason: `${result.reason}; ${cause}` };
}

/** Summarize a read registry for receipts; undefined only when the file is absent. */
export function outageWaiverSummary(outage) {
  if (!outage.present) {
    return undefined;
  }
  return {
    path: OUTAGE_WAIVERS_PATH,
    declared: outage.declared,
    live: outage.live.map((entry) => receiptWaiver(entry.waiver)),
    findings: outage.findings,
  };
}
