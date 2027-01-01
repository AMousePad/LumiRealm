export interface WorldInfoEntryView {
  readonly id: string;
  readonly disabled: boolean;
  /** Always-active entries skip every key query and latch without a key match. */
  readonly constant?: boolean;
  /** The entry's own scan window, null for the default. */
  readonly scan_depth?: number | null;
  /** Used by inject_lore to find injection targets (matches target.comment). */
  readonly comment: string;
  readonly key: readonly string[];
  /** Secondary keys for sticky-var match scans alongside primary. */
  readonly keysecondary: readonly string[];
  /** Post-decorator-strip entry content. Used as inject_lore base and
   *  surfaces verbatim into the position pt_* macro. */
  readonly content: string;
  readonly priority: number;
  /** Risu's insertorder. Priority only ranks the token budget there. */
  readonly order_value?: number;
  readonly selective?: boolean;
  readonly selective_logic?: number;
  readonly use_regex?: boolean;
  readonly case_sensitive?: boolean;
  readonly match_whole_words?: boolean;
  readonly probability?: number;
  readonly use_probability?: boolean;
  readonly prevent_recursion?: boolean;
  readonly exclude_recursion?: boolean;
  readonly extensions: Readonly<Record<string, unknown>>;
}
