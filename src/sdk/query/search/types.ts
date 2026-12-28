/**
 * @module sdk/query/search/types
 * Shared search result and pipeline state contracts; no runtime dependencies.
 */
import type { PmReadOutputMetadata } from "../../read-output-contracts.js";
import {
  type QueryExpansionConfig,
  type RerankConfig
} from "../../../core/search/relevance.js";
import type {
  ItemMetadata
} from "../../../types/index.js";
import {
  type WorkspaceMemoryRollup
} from "../../workspace-memory.js";
import {
  type SearchMatchMode,
  type SearchModeSource,
  type SearchOptions,
  type SearchProjectionConfig,
  type SearchProjectionMode
} from "../search-contracts.js";
import {
  type SearchMode
} from "../search-rendering.js";

/**
 * Row of the full form: the whole item beside the score. A type alias and not an
 * interface, so code that reads a row as `Record<string, unknown>` compiles.
 */
export type SearchHit = {
  /** Value that configures or reports item for this contract. */
  item: ItemMetadata;
  /** Value that configures or reports score for this contract. */
  score: number;
  /** Value that configures or reports matched fields for this contract. */
  matched_fields: string[];
  // GH-181: whether every distinct query token matched some searchable field.
  // Used by --match-mode and (hard filter) and the default all-terms ranking
  // bonus. Not projected into output rows.
  /** Value that configures or reports matched all terms for this contract. */
  matched_all_terms?: boolean;
  // GH-281: marks the keyword hit produced by the exact full-ID / short-ID
  // early-return in scoreDocument(). The semantic & hybrid ranking paths use it
  // to guarantee the exact-ID target ALWAYS ranks #1 (and is exempt from the
  // score threshold / limit), so the keyword-mode exact-ID guarantee is never
  // lost once vector blending is active. SHORT_ID matches keep score=900 and
  // full-ID matches keep score=1000, so sortHits still orders full above short.
  // Not projected into output rows.
  /** Value that configures or reports exact id match for this contract. */
  exact_id_match?: boolean;
  // GH-157: per-field matched-text snippets, populated only when the caller
  // passes --highlight. Each entry pairs a matched field name with a snippet of
  // its text where the matching token runs are wrapped in the «…» markers.
  /** Value that configures or reports highlights for this contract. */
  highlights?: SearchHitHighlight[];
};

/**
 * Pairs a matched field name with a snippet of its text where every matching
 * token run is wrapped in the {@link HIGHLIGHT_OPEN}/{@link HIGHLIGHT_CLOSE}
 * markers. Emitted on {@link SearchHit.highlights} when `--highlight` is set.
 */
export interface SearchHitHighlight {
  /** Value that configures or reports field for this contract. */
  field: string;
  /** Value that configures or reports snippet for this contract. */
  snippet: string;
}

/**
 * Row of the short form, which a search gives without `full` and `fields`: the
 * item's main fields beside the score, in the order of
 * `DEFAULT_COMPACT_SEARCH_FIELDS`. `highlights` is there when `highlight` asks
 * for it.
 */
export type SearchCompactHit = Pick<
  ItemMetadata,
  "id" | "title" | "status" | "type" | "priority" | "updated_at"
> &
  Pick<SearchHit, "score" | "matched_fields" | "highlights">;

/** Any row a search can give: full, short, or with the fields the caller named. */
export type SearchResultItem = SearchHit | SearchCompactHit | Record<string, unknown>;

/** Marks an option that can be left out. Without `strictNullChecks` its type alone does not say so. */
interface Unset {
  /** No option value has this field, so none is taken for the mark. */
  readonly optionIsLeftOut: never;
}

/** Type of one option, with {@link Unset} when the options may not hold it, and `unknown` when nothing is known about it. */
type OptionValue<Options, Key extends PropertyKey> = Key extends keyof Options
  ? 0 extends 1 & Options[Key]
    ? unknown
    : Options[Key] | (Options extends Record<Key, unknown> ? never : Unset)
  : Unset;

/** Whether an option is certainly left out. */
type IsUnset<Value> = [Value] extends [Unset | undefined] ? true : false;

/** Whether an option is certainly on. Unset is ruled out first: without `strictNullChecks` undefined also extends true. */
type IsOn<Value> = IsUnset<Value> extends true ? false : [Value] extends [true] ? true : false;

/** Rows of the two fixed forms. A boolean known only at run time can select either. */
type SearchFormRow<Full, Compact> = IsOn<Full> extends true
  ? SearchHit
  : IsOn<Compact> extends true
    ? SearchCompactHit
    : IsUnset<Full | Compact> extends true
      ? SearchCompactHit
      : SearchHit | SearchCompactHit;

/** Whether an option of this type can be left out, also where nothing is known about it. */
type MayBeUnset<Value> = unknown extends Value ? true : [Extract<Value, Unset | undefined>] extends [never] ? false : true;

/**
 * Row type that the options of `PmClient.search` select (GH-1918): the short
 * form without a selection, {@link SearchHit} for `full: true`, and unknown
 * values for `fields`. `outputInclude`, in either spelling, removes fields from
 * any form, so its rows promise none.
 */
export type SearchRowFor<Options> = Options extends unknown
  ? IsUnset<OptionValue<Options, "outputInclude"> | OptionValue<Options, "output_include">> extends true
    ? IsUnset<OptionValue<Options, "fields">> extends true
      ? SearchFormRow<OptionValue<Options, "full">, OptionValue<Options, "compact">>
      : MayBeUnset<OptionValue<Options, "fields">> extends true
        ? Record<string, unknown> | SearchFormRow<OptionValue<Options, "full">, OptionValue<Options, "compact">>
        : Record<string, unknown>
    : SearchResultItem
  : never;

interface SearchResultBase<Row> extends Partial<PmReadOutputMetadata> {
  query: string;
  mode: SearchMode;
  /** Which layer chose `mode` before any runtime fallback: the caller, `search.default_mode`, or the workspace-state default. */
  mode_source?: SearchModeSource;
  items: Row[];
  count: number;
  /**
   * Hits that matched after filters and score threshold, before the row limit,
   * an output limit or a budget cut the page. A semantic or hybrid search counts
   * the candidates it ranked. `count` is the number of rows on the page, or this
   * total when only the count was asked. Absent on a page that `after`
   * continues. A `limit` of 0 can skip the match and then names none; ask with
   * `count` instead (GH-181, GH-1916).
   */
  total?: number;
  /** Whether additional ranked hits remain after this page. */
  has_more?: boolean;
  /** Opaque continuation cursor when additional hits remain. */
  next_cursor?: string;
  /** Effective page size for this response. */
  applied_limit?: number;
  /** Explicit marker that the response is a bounded page. */
  truncated?: true;
  // --count mode: count-only response carries the matched total and skips the
  // hit rows entirely (items is empty). `count` reflects the same total.
  count_only?: boolean;
  warnings?: string[];
  /** Historical epoch and epic rollups matching the query in large workspaces. */
  workspace_memory?: {
    /** Persistence freshness for the derived projection. */
    cache_status: "fresh" | "rebuilt";
    /** Matching bounded rollups, ordered by term coverage and recency. */
    matches: WorkspaceMemoryRollup[];
  };
}

/** Documents the search compact result payload exchanged by command, SDK, and package integrations. */
export interface SearchCompactResult<Row = SearchResultItem> extends SearchResultBase<Row> {
  /** Value that configures or reports filters for this contract. */
  filters: Record<string, unknown>;
  /** Value that configures or reports projection for this contract. */
  projection?: undefined;
  /** Value that configures or reports now for this contract. */
  now?: undefined;
}

/** Documents the search verbose result payload exchanged by command, SDK, and package integrations. */
export interface SearchVerboseResult<Row = SearchResultItem> extends SearchResultBase<Row> {
  /** Value that configures or reports filters for this contract. */
  filters: Record<string, unknown>;
  /** Value that configures or reports projection for this contract. */
  projection: {
    mode: SearchProjectionMode;
    fields: string[] | null;
  };
  /** Value that configures or reports now for this contract. */
  now: string;
}

/** Answer of a search. `Row` is the type of its items; without one, any form is possible. */
export type SearchResult<Row = SearchResultItem> = SearchCompactResult<Row> | SearchVerboseResult<Row>;

/** Validated search input shared by corpus selection, retrieval and result construction. */
interface PreparedSearchInput {
  query: string;
  options: SearchOptions;
  inlineWarnings: string[];
  highlight: boolean;
  includeLinked: boolean;
  titleExact: boolean;
  phraseExact: boolean;
  matchMode: SearchMatchMode;
  minScoreOverride: number | undefined;
  countOnly: boolean;
  tokens: string[];
  normalizedQuery: string;
  limit: number | undefined;
  projection: SearchProjectionConfig;
  modeWasExplicit: boolean;
}

/** Resolved query settings and evidence retained while shaping the final response. */
interface SearchResponseContext {
  query: string;
  effectiveMode: SearchMode;
  modeSource: SearchModeSource;
  matchMode: SearchMatchMode;
  options: SearchOptions;
  includeLinked: boolean;
  titleExact: boolean;
  phraseExact: boolean;
  scoreThreshold: number;
  hybridSemanticWeight: number;
  queryExpansion: QueryExpansionConfig;
  rerank: RerankConfig;
  projection: SearchProjectionConfig;
  warnings: string[];
  runtimeFieldFilters: Record<string, unknown>;
}

export { PreparedSearchInput,SearchResponseContext };
