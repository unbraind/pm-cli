/** Compile-time proof that the options of a search decide the type of its rows (GH-1918). */
import {
  PmClient, search,
  type ItemMetadata, type SearchCompactHit, type SearchHit, type SearchOptions, type SearchResult, type SearchResultItem, type SearchRowFor,
} from "../../src/sdk/index.js";
import type { DEFAULT_COMPACT_SEARCH_FIELDS } from "../../src/sdk/query/projection-contracts.js";
import type { SearchCompactHit as CoreCompactHit, SearchHit as CoreHit, SearchRowFor as CoreRowFor } from "../../src/sdk/core.js";

type Same<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;
/** Compiles only for the exact type, so a row that became `any` or a wider union is an error. */
function same<Left, Right>(proof: Same<Left, Right>): void {
  void proof;
}

declare const client: PmClient;
declare const flag: boolean;
declare const maybeFull: { full: true } | undefined;

/** The three forms, as a package reads them. */
async function readForms(): Promise<void> {
  for (const page of [await client.search("login"), await client.search("login", { limit: "5", compact: true }), await search("login")]) {
    const [row] = page.items;
    if (!row) continue;
    const text: string[] = [row.id, row.title, row.status, row.type, row.updated_at, ...row.matched_fields];
    const numbers: number[] = [row.priority, row.score];
    void [text, numbers, row.highlights?.[0]?.snippet];
    // @ts-expect-error the short form has no nested item
    void row.item;
    // @ts-expect-error the short form does not carry the description
    void row.description;
  }
  for (const page of [await client.search("login", { full: true }), await search("login", { full: true, compact: false })]) {
    const [row] = page.items;
    if (!row) continue;
    const item: ItemMetadata = row.item;
    const score: string = row.score.toFixed(2);
    void [item.title, score];
    // @ts-expect-error the full form keeps the title in the item
    void row.title;
    // A cast that was needed before still compiles.
    void (row as Record<string, unknown>);
  }
  for (const row of (await client.search("login", { fields: "id,score" })).items) {
    const deadline: unknown = row.deadline;
    // @ts-expect-error a chosen field has an unknown value
    const score: number = row.score;
    void [deadline, score];
  }

  // Options known only at run time: one check tells the two forms apart.
  const either = await client.search("login", { full: flag });
  for (const row of either.items) {
    const title: string = "item" in row ? row.item.title : row.title;
    void [title, row.score.toFixed(2)];
    // @ts-expect-error the row can be a full hit, whose title is in the item
    void row.title;
  }
  const any: SearchResult = either;
  void any;

}
void readForms;

/** Options that can be missing give the short form when they are. */
async function readMissingOptions(): Promise<void> {
  for (const page of [await client.search("login", maybeFull), await search("login", maybeFull, {})]) {
    for (const row of page.items) {
      const title: string = "item" in row ? row.item.title : row.title;
      void title;
      // @ts-expect-error the row can be the short form, which has no nested item
      void row.item;
    }
  }
  // A type argument is no option: without one the rows stay short.
  for (const page of [await client.search<{ full: true }>("login"), await search<{ full: true }>("login")]) {
    // @ts-expect-error the row can be the short form
    void page.items[0]?.item;
  }
  const forwarded: Parameters<typeof client.search> = ["login", { full: true }];
  void forwarded;
  // The spelling with an underscore selects the same rows and results.
  const [included] = (await client.search("login", { full: true, output_include: "id" })).items;
  // @ts-expect-error a selection of fields promises none
  void included?.score.toFixed(2);
  // A session whose type is unknown can bring references to rows it already read, as a known one does.
  const parsed = JSON.parse("{}");
  for (const session of [await client.search("login", { output_session: "{}" }), await client.search("login", { outputSession: parsed })]) {
    // @ts-expect-error a row can be such a reference
    void session.items[0]?.title.length;
  }
}

same<SearchRowFor<Record<never, never>>, SearchCompactHit>(true);
same<SearchRowFor<{ full: undefined; fields: undefined }>, SearchCompactHit>(true);
same<SearchRowFor<{ full: boolean }>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ full?: true }>, SearchHit | SearchCompactHit>(true);
// An index signature permits an option without requiring it, so the short form stays possible.
type FullByPattern = Record<`full${string}`, true>;
same<SearchRowFor<FullByPattern>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ compact: boolean }>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ full: true } | { compact: true }>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ full: true; fields?: string }>, SearchHit | Record<string, unknown>>(true);
same<SearchRowFor<{ fields: string }>, Record<string, unknown>>(true);
same<SearchRowFor<SearchOptions>, SearchResultItem>(true);
same<SearchRowFor<Record<string, unknown>>, SearchResultItem>(true);
same<SearchRowFor<any>, SearchResultItem>(true); // eslint-disable-line @typescript-eslint/no-explicit-any
same<SearchRowFor<{ full: true; outputInclude: string }>, SearchResultItem>(true);
same<SearchRowFor<{ full: true; outputInclude: undefined }>, SearchHit>(true);
same<SearchRowFor<{ full: true; output_include: string }>, SearchResultItem>(true);
same<SearchRowFor<{ full: true; output_include: undefined }>, SearchHit>(true);
same<SearchRowFor<{ full: true } | undefined>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ fields: unknown }>, Record<string, unknown> | SearchCompactHit>(true);
same<SearchRowFor<{ full: false }>, SearchHit | SearchCompactHit>(true);
same<SearchRowFor<{ full: false; compact: true }>, SearchCompactHit>(true);
same<CoreRowFor<{ full: true }>, CoreHit>(true);
same<CoreRowFor<object>, CoreCompactHit>(true);
// The type names exactly the fields that the short form writes; `highlights` comes on request.
same<(typeof DEFAULT_COMPACT_SEARCH_FIELDS)[number], Exclude<keyof SearchCompactHit, "highlights">>(true);
// @ts-expect-error the helper refuses a wrong form
same<SearchRowFor<{ full: true }>, SearchCompactHit>(true);
void readMissingOptions;
