export interface WorldInfoEntryView {
  readonly id: string;
  readonly disabled: boolean;
  readonly constant?: boolean;
  readonly scan_depth?: number | null;
  readonly comment: string;
  readonly key: readonly string[];
  readonly keysecondary: readonly string[];
  readonly content: string;
  readonly priority: number;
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
