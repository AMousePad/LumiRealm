export const FIXED_CLOCK_MS = Date.UTC(2026, 2, 5, 9, 4, 7);
export const FIXED_RANDOM = 0.5;
export const DEFAULT_CHAR_ID = 'char-parity';
export const DEFAULT_CHAT_ID = 'chat-parity';

export interface ParityMessageInput {
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly createdAt?: number;
}

export interface ParityLoreEntryInput {
  readonly key: string;
  readonly secondkey?: string;
  readonly content: string;
  readonly comment?: string;
  readonly insertorder: number;
  readonly alwaysActive?: boolean;
  readonly selective?: boolean;
  readonly useRegex?: boolean;
}

export interface Tier1ParityInput {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly template: string;
  readonly risuRef: string;
  readonly vars?: {
    readonly local?: Readonly<Record<string, string>>;
    readonly global?: Readonly<Record<string, string>>;
    readonly charDefaults?: string;
    readonly presetDefaults?: string;
  };
  readonly character?: {
    readonly name?: string;
    readonly description?: string;
    readonly personality?: string;
    readonly scenario?: string;
    readonly firstMessage?: string;
    readonly authorsNote?: string;
  };
  readonly userName?: string;
  readonly personaText?: string;
  readonly messages?: readonly ParityMessageInput[];
  readonly positionPt?: Readonly<Record<string, string>>;
  readonly mode?: 'prompt' | 'display' | 'rmVar' | 'runVar';
  readonly role?: 'system' | 'user' | 'assistant';
}

export interface ParityPromptItemInput {
  readonly type:
    | 'plain'
    | 'jailbreak'
    | 'cot'
    | 'description'
    | 'persona'
    | 'authornote'
    | 'lorebook'
    | 'chat'
    | 'memory'
    | 'postEverything'
    | 'chatML'
    | 'cache';
  readonly type2?: 'normal' | 'globalNote' | 'main';
  readonly role?: 'system' | 'user' | 'bot' | 'all';
  readonly role2?: 'system' | 'user' | 'bot';
  readonly name?: string;
  readonly text?: string;
  readonly innerFormat?: string;
  readonly defaultText?: string;
  readonly rangeStart?: number;
  readonly rangeEnd?: number | 'end';
  readonly depth?: number;
  readonly chatAsOriginalOnSystem?: boolean;
}

export interface Tier2ParityInput {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly risuRef: string;
  readonly promptTemplate: readonly ParityPromptItemInput[];
  readonly character: {
    readonly name: string;
    readonly desc: string;
    readonly personality?: string;
    readonly scenario?: string;
    readonly firstMessage?: string;
    readonly replaceGlobalNote?: string;
    readonly defaultVariables?: string;
  };
  readonly userName?: string;
  readonly personaPrompt?: string;
  readonly chatNote?: string;
  readonly messages?: readonly ParityMessageInput[];
  readonly lorebook?: readonly ParityLoreEntryInput[];
  readonly scriptstate?: Readonly<Record<string, string>>;
  readonly globalVars?: Readonly<Record<string, string>>;
  readonly templateDefaultVariables?: string;
  readonly postEndInnerFormat?: string;
  readonly promptSettings?: { readonly sendChatAsSystem?: boolean };
  readonly jailbreakToggle?: boolean;
}

export interface GoldenPromptMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'function';
  readonly content: string;
  readonly cachePoint?: boolean;
}

export interface PresetParityGoldenFile {
  readonly risuCommit: string;
  readonly tier1: Readonly<Record<string, string>>;
  readonly tier2: Readonly<Record<string, readonly GoldenPromptMessage[]>>;
}

const MULTI_TURN_MESSAGES: readonly ParityMessageInput[] = [
  { role: 'user', content: 'First user line', createdAt: FIXED_CLOCK_MS - 30_000 },
  { role: 'assistant', content: 'First reply line', createdAt: FIXED_CLOCK_MS - 20_000 },
  { role: 'user', content: 'Second user line', createdAt: FIXED_CLOCK_MS - 10_000 },
];

export const tier1Cases: readonly Tier1ParityInput[] = [
  {
    id: 'dynamic_name_replace',
    category: 'dynamic-and-nested',
    description: 'macro name assembled from a chat variable dispatches replace',
    template: '{{{{getvar::op}}::Hello::l::L}}',
    risuRef: 'risuChatParser innermost-first evaluation',
    vars: { local: { op: 'replace' } },
  },
  {
    id: 'dynamic_name_mixed_case',
    category: 'dynamic-and-nested',
    description: 'dynamically assembled mixed-case macro name normalizes',
    template: '{{{{getvar::op}}::Hello::l::L}}',
    risuRef: 'risuChatParser and matcher name normalization',
    vars: { local: { op: 'Re_Place' } },
  },
  {
    id: 'dynamic_name_equal',
    category: 'dynamic-and-nested',
    description: 'dynamic operator and dynamic operands evaluate innermost-first',
    template: '{{{{getvar::op}}::{{getvar::lhs}}::{{getvar::rhs}}}}',
    risuRef: 'risuChatParser innermost-first evaluation',
    vars: { local: { op: 'equal', lhs: 'alpha', rhs: 'alpha' } },
  },
  {
    id: 'dynamic_arg_random_choices',
    category: 'dynamic-and-nested',
    description: 'random receives its comma list from a global toggle variable',
    template: '{{random::{{getglobalvar::toggle_choices}}}}',
    risuRef: 'registerCBS(random) with nested argument',
    vars: { global: { toggle_choices: 'red,green,blue' } },
  },
  {
    id: 'dynamic_nested_braces_in_lastmessageid',
    category: 'dynamic-and-nested',
    description: 'nested macro inside lastmessageid still resolves in Risu frame',
    template: '{{lastmessageid::{{getvar::unused}}}}',
    risuRef: 'registerCBS(lastmessageid) with nested argument',
    vars: { local: { unused: 'x' } },
    messages: MULTI_TURN_MESSAGES,
  },
  {
    id: 'dynamic_nested_logic_gate',
    category: 'dynamic-and-nested',
    description: 'nested and, equal, not_equal, and calc inside an if header',
    template: '{{#if {{and::{{equal::{{getglobalvar::toggle_mode}}::2}}::{{not_equal::{{getvar::stage}}::null}}}}}}active{{/if}}',
    risuRef: 'blockStartMatcher(#if) with nested logic macros',
    vars: { local: { stage: 'ready' }, global: { toggle_mode: '2' } },
  },
  {
    id: 'dynamic_each_slot_globalvar',
    category: 'dynamic-and-nested',
    description: 'each iterates array macro and reads dynamic toggle names via slot',
    template:
      '{{settempvar::hit::0}}' +
      '{{#each {{array::toggle_a::toggle_b}} k}}' +
      '{{#if {{equal::{{getglobalvar::{{slot::k}}}}::1}}}}' +
      '{{settempvar::hit::1}}{{/if}}{{/each}}' +
      '{{#if {{equal::{{tempvar::hit}}::1}}}}MATCH{{/if}}',
    risuRef: 'risuChatParser(#each) with array and dynamic getglobalvar',
    vars: { global: { toggle_a: '0', toggle_b: '1' } },
  },

  {
    id: 'norm_case_replace',
    category: 'normalization',
    description: 'capitalized macro name normalizes to lowercase',
    template: '{{Replace::Hello::l::L}}',
    risuRef: 'matcher name normalization',
  },
  {
    id: 'norm_upper_replace',
    category: 'normalization',
    description: 'uppercase macro name normalizes to lowercase',
    template: '{{REPLACE::Hello::l::L}}',
    risuRef: 'matcher name normalization',
  },
  {
    id: 'norm_leading_space_replace',
    category: 'normalization',
    description: 'leading space in macro name is stripped before lookup',
    template: '{{ replace::Hello::l::L}}',
    risuRef: 'matcher name normalization',
  },
  {
    id: 'norm_underscore_replace',
    category: 'normalization',
    description: 'underscores inside macro name are stripped before lookup',
    template: '{{re_place::Hello::l::L}}',
    risuRef: 'matcher name normalization',
  },
  {
    id: 'norm_hyphen_replace',
    category: 'normalization',
    description: 'hyphens inside macro name are stripped before lookup',
    template: '{{re-place::Hello::l::L}}',
    risuRef: 'matcher name normalization',
  },
  {
    id: 'norm_hyphen_greater_equal',
    category: 'normalization',
    description: 'hyphenated greater-equal resolves to greaterequal',
    template: '{{greater-equal::5::3}}|{{greater-equal::2::3}}',
    risuRef: 'matcher name normalization with greaterequal',
  },
  {
    id: 'norm_mixed_greater_equal',
    category: 'normalization',
    description: 'mixed case and underscore greater_equal resolves',
    template: '{{Greater_Equal::5::5}}',
    risuRef: 'matcher name normalization with greaterequal',
  },
  {
    id: 'norm_capital_random',
    category: 'normalization',
    description: 'capitalized Random resolves to random',
    template: '{{Random::alpha,beta,gamma}}',
    risuRef: 'matcher name normalization with random',
  },
  {
    id: 'norm_not_equal_variants',
    category: 'normalization',
    description: 'notequal spelling variants all normalize identically',
    template: '{{not_equal::a::b}}|{{notequal::a::b}}|{{Not-Equal::a::a}}',
    risuRef: 'matcher name normalization with notequal',
  },
  {
    id: 'norm_prev_chat_log_variants',
    category: 'normalization',
    description: 'previouschatlog spelling variants all normalize identically',
    template: '{{previous_chat_log::0}}|{{previouschatlog::0}}|{{Previous-Chat-Log::0}}',
    risuRef: 'matcher name normalization with previouschatlog',
    messages: MULTI_TURN_MESSAGES,
  },

  {
    id: 'single_colon_replace',
    category: 'single-colon',
    description: 'replace splits arguments on single colons when double colons are absent',
    template: '{{replace:Hello:l:L}}',
    risuRef: 'matcher single-colon argument splitting',
  },
  {
    id: 'single_colon_roll_1',
    category: 'single-colon',
    description: 'roll accepts single-colon argument',
    template: '{{roll:1}}',
    risuRef: 'matcher single-colon argument splitting with roll',
  },
  {
    id: 'single_colon_roll_20',
    category: 'single-colon',
    description: 'roll with single-colon d20 uses deterministic RNG',
    template: '{{roll:20}}',
    risuRef: 'matcher single-colon argument splitting with roll',
  },
  {
    id: 'single_colon_random',
    category: 'single-colon',
    description: 'random splits multiple single-colon choices',
    template: '{{random:alpha:beta:gamma}}',
    risuRef: 'matcher single-colon argument splitting with random',
  },
  {
    id: 'single_colon_getglobalvar',
    category: 'single-colon',
    description: 'getglobalvar accepts single-colon variable name',
    template: '{{getglobalvar:toggle_flag}}',
    risuRef: 'matcher single-colon argument splitting with getglobalvar',
    vars: { global: { toggle_flag: 'enabled' } },
  },
  {
    id: 'single_colon_when_falsy',
    category: 'single-colon',
    description: 'single-colon #when header is treated as falsy block and takes else branch',
    template: '{{#when:1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) non-matching prefix fallback',
  },

  {
    id: 'when_keep_leading_space_falsy',
    category: 'when-blocks',
    description: 'when truthiness does not trim leading spaces',
    template: '{{#when::keep:: 1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) exact isTruthy',
  },
  {
    id: 'when_keep_trailing_space_falsy',
    category: 'when-blocks',
    description: 'when truthiness does not trim trailing spaces',
    template: '{{#when::keep::1 }}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) exact isTruthy',
  },
  {
    id: 'when_not_leading_space',
    category: 'when-blocks',
    description: 'when not treats space-padded 1 as falsy so negation is truthy',
    template: '{{#when::not:: 1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) not with exact isTruthy',
  },
  {
    id: 'when_malformed_and_1',
    category: 'when-blocks',
    description: 'malformed when and with one operand evaluates falsy without throwing',
    template: '{{#when::and::1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed binary operator arity',
  },
  {
    id: 'when_malformed_or_0',
    category: 'when-blocks',
    description: 'malformed when or with falsy operand evaluates falsy without throwing',
    template: '{{#when::or::0}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed binary operator arity',
  },
  {
    id: 'when_malformed_or_1',
    category: 'when-blocks',
    description: 'malformed when or with truthy right operand short-circuits truthy',
    template: '{{#when::or::1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed binary operator arity',
  },
  {
    id: 'when_malformed_is_1',
    category: 'when-blocks',
    description: 'malformed when is with missing left operand evaluates falsy',
    template: '{{#when::is::1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed binary operator arity',
  },
  {
    id: 'when_malformed_vis_1',
    category: 'when-blocks',
    description: 'malformed when vis with missing variable name does not throw',
    template: '{{#when::vis::1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed vis arity',
  },
  {
    id: 'when_malformed_tis_1',
    category: 'when-blocks',
    description: 'malformed when tis with missing toggle name does not throw',
    template: '{{#when::tis::1}}a{{:else}}b{{/}}',
    risuRef: 'blockStartMatcher(#when) malformed tis arity',
  },
  {
    id: 'when_space_truthy_and_falsy',
    category: 'when-blocks',
    description: 'space-delimited #when supports truthy, falsy, and else',
    template: '{{#when 1}}yes{{/}}|{{#when 0}}yes{{:else}}no{{/}}|{{#when true}}ok{{/}}',
    risuRef: 'blockStartMatcher(#when) space form',
  },
  {
    id: 'when_operators_logic_rtl',
    category: 'when-blocks',
    description: 'when logical operators evaluate right-to-left',
    template:
      '{{#when::1::or::0::and::0}}T{{:else}}F{{/}}|' +
      '{{#when::0::and::1::or::1}}T{{:else}}F{{/}}|' +
      '{{#when::1::and::not::0}}T{{:else}}F{{/}}|' +
      '{{#when::0::or::not::true}}T{{:else}}F{{/}}',
    risuRef: 'blockStartMatcher(#when) right-to-left logic evaluation',
  },
  {
    id: 'when_operators_eq_cmp',
    category: 'when-blocks',
    description: 'when supports is, isnot, and numeric comparison operators',
    template:
      '{{#when::foo::is::foo}}1{{:else}}0{{/}}|' +
      '{{#when::foo::isnot::bar}}1{{:else}}0{{/}}|' +
      '{{#when::10::>::2}}1{{:else}}0{{/}}|' +
      '{{#when::2::<::10}}1{{:else}}0{{/}}|' +
      '{{#when::5::>=::5}}1{{:else}}0{{/}}|' +
      '{{#when::5::<=::4}}1{{:else}}0{{/}}',
    risuRef: 'blockStartMatcher(#when) equality and numeric comparisons',
  },
  {
    id: 'when_operators_var_toggle',
    category: 'when-blocks',
    description: 'when supports var, toggle, vis, visnot, tis, and tisnot',
    template:
      '{{#when::var::flag}}1{{:else}}0{{/}}|' +
      '{{#when::toggle::opt}}1{{:else}}0{{/}}|' +
      '{{#when::stage::vis::two}}1{{:else}}0{{/}}|' +
      '{{#when::stage::visnot::two}}1{{:else}}0{{/}}|' +
      '{{#when::mode::tis::3}}1{{:else}}0{{/}}|' +
      '{{#when::mode::tisnot::3}}1{{:else}}0{{/}}',
    risuRef: 'blockStartMatcher(#when) variable and toggle operators',
    vars: {
      local: { flag: '1', stage: 'two' },
      global: { toggle_opt: 'true', toggle_mode: '3' },
    },
  },
  {
    id: 'when_unknown_operator_fallback',
    category: 'when-blocks',
    description: 'unknown when operator falls back to truthiness of right operand',
    template: '{{#when::bogus::1}}T{{:else}}F{{/}}|{{#when::bogus::0}}T{{:else}}F{{/}}',
    risuRef: 'blockStartMatcher(#when) default switch branch',
  },
  {
    id: 'when_modes_whitespace',
    category: 'when-blocks',
    description: 'when normal, keep, and legacy modes apply distinct whitespace rules',
    template:
      '[{{#when::1}}\n\n  A  \n  B  \n\n{{/}}]|' +
      '[{{#when::keep::1}}\n  A\n{{/}}]|' +
      '[{{#when::legacy::1}}\n  A\n  B\n{{/}}]',
    risuRef: 'blockEndMatcher newif, keep, and legacy modes',
  },
  {
    id: 'when_legacy_false_short_circuits',
    category: 'when-blocks',
    description: 'false legacy when enters pure ignore mode and skips body side effects',
    template: '{{#when::legacy::0}}{{settempvar::side::ran}}body{{/}}|{{tempvar::side}}',
    risuRef: 'blockStartMatcher(#when::legacy) ignore pure mode',
  },
  {
    id: 'when_normal_false_eager_side_effect',
    category: 'when-blocks',
    description: 'false non-legacy when evaluates body eagerly before selecting else',
    template: '{{#when::0}}{{settempvar::side::ran}}a{{:else}}b{{/}}|{{tempvar::side}}',
    risuRef: 'risuChatParser newif-falsy eager body evaluation',
  },
  {
    id: 'when_multiline_else_nested',
    category: 'when-blocks',
    description: 'nested when blocks with inline and multiline else resolve accurately',
    template: '{{#when::1}}\n{{#when::0}}innerA{{:else}}innerB{{/}}\n{{:else}}\nouterB\n{{/}}',
    risuRef: 'blockEndMatcher multiline else selection',
  },

  {
    id: 'if_vs_if_pure_whitespace',
    category: 'control-blocks',
    description: 'if trims lines while if_pure preserves exact indentation and newlines',
    template: '[{{#if 1}}\n  A\n  B\n{{/}}]|[{{#if_pure 1}}\n  A\n  B\n{{/}}]',
    risuRef: 'blockEndMatcher parse vs ifpure',
  },
  {
    id: 'if_leading_space_and_tail',
    category: 'control-blocks',
    description: 'if rejects double-space condition and accepts trailing tokens after 1',
    template: '[{{#if  1}}A{{/}}]|[{{#if 1 extra}}B{{/}}]',
    risuRef: 'blockStartMatcher(#if) split behavior',
  },
  {
    id: 'if_no_comparison_operator',
    category: 'control-blocks',
    description: 'if does not evaluate host comparison operators in condition text',
    template: '[{{#if cats > dogs}}A{{/}}]|[{{#if 5 > 2}}B{{/}}]',
    risuRef: 'blockStartMatcher(#if) exact string equality check',
  },
  {
    id: 'each_json_and_array_and_keep',
    category: 'control-blocks',
    description: 'each handles JSON array, array macro, bare variable form, and keep mode',
    template:
      '[{{#each ["x","y"] as v}} {{slot::v}} {{/}}]|' +
      '[{{#each {{array::p::q}} v}} {{slot::v}} {{/}}]|' +
      '[{{#each::keep ["x","y"] as v}} {{slot::v}}\n{{/}}]',
    risuRef: 'risuChatParser(#each) expansion and trimLines',
  },
  {
    id: 'each_nested_2d',
    category: 'control-blocks',
    description: 'nested each iterates 2D JSON arrays',
    template: '{{#each::keep [[1,2],[3,4]] as row}}{{#each::keep {{slot::row}} as n}}{{slot::n}}{{/}}-{{/}}',
    risuRef: 'risuChatParser(#each) nested loop splice',
  },
  {
    id: 'escape_and_escape_keep',
    category: 'control-blocks',
    description: 'escape blocks prevent nested macro expansion and respect keep whitespace',
    template: '[{{#escape}}\n  {{char}}\n{{/}}]|[{{#escape::keep}}\n  {{char}}\n{{/}}]',
    risuRef: 'blockEndMatcher escape and risuEscape',
  },
  {
    id: 'numbered_and_short_closers',
    category: 'control-blocks',
    description: 'closers pop the innermost open block regardless of label',
    template: '{{#if 1}}A{{#if 0}}B{{/2}}C{{/1}}',
    risuRef: 'risuChatParser block closer stack pop',
  },

  {
    id: 'slot_bare_literal',
    category: 'slot-and-comments',
    description: 'bare slot macro stays literal during CBS parsing for later single-fill replacement',
    template: 'A{{slot}}B{{slot}}C',
    risuRef: 'registerCBS(slot) doc_only skipped by initMatcher',
  },
  {
    id: 'slot_inside_when',
    category: 'slot-and-comments',
    description: 'slot inside a truthy when block survives parser evaluation',
    template: '{{#when::1}}Head {{slot}} Tail{{/}}',
    risuRef: 'registerCBS(slot) doc_only inside block',
  },
  {
    id: 'slot_named_outside_each',
    category: 'slot-and-comments',
    description: 'named slot outside an each loop remains literal',
    template: 'X{{slot::missing}}Y',
    risuRef: 'registerCBS(slot) doc_only outside #each',
  },
  {
    id: 'comment_space_literal',
    category: 'slot-and-comments',
    description: 'space-delimited // comment remains literal in risuChatParser',
    template: 'A{{// inline note}}B',
    risuRef: 'registerCBS(//) doc_only in risuChatParser',
  },
  {
    id: 'comment_double_colon_literal',
    category: 'slot-and-comments',
    description: 'double-colon // comment remains literal in risuChatParser',
    template: 'A{{//::inline note}}B',
    risuRef: 'registerCBS(//) doc_only in risuChatParser',
  },
  {
    id: 'comment_single_colon_literal',
    category: 'slot-and-comments',
    description: 'single-colon // comment remains literal in risuChatParser',
    template: 'A{{//:inline note}}B',
    risuRef: 'registerCBS(//) doc_only in risuChatParser',
  },

  {
    id: 'collision_replace_arg_order',
    category: 'host-collisions',
    description: 'replace takes haystack, needle, replacement in Risu order',
    template: '{{replace::banana::a::o}}',
    risuRef: 'registerCBS(replace)',
  },
  {
    id: 'collision_join_array_first',
    category: 'host-collisions',
    description: 'join takes JSON array first and separator second',
    template: '{{join::["a","b","c"]::, }}',
    risuRef: 'registerCBS(join)',
  },
  {
    id: 'collision_split_json_array',
    category: 'host-collisions',
    description: 'split returns a JSON array string',
    template: '{{split::a,b,c::,}}',
    risuRef: 'registerCBS(split)',
  },
  {
    id: 'collision_startswith_endswith',
    category: 'host-collisions',
    description: 'startswith and endswith return numeric 1 or 0 strings',
    template: '{{startswith::hello::he}}|{{startswith::hello::zz}}|{{endswith::hello::lo}}|{{endswith::hello::zz}}',
    risuRef: 'registerCBS(startswith, endswith)',
  },
  {
    id: 'collision_date_time_iso',
    category: 'host-collisions',
    description: 'isodate, isotime, unixtime, and date and time formatting match Risu',
    template: '{{isodate}}|{{isotime}}|{{unixtime}}|{{date::YYYY}}|{{date::YYYY::1700000000000}}|{{time::YYYY::1700000000000}}',
    risuRef: 'registerCBS(isodate, isotime, unixtime, date, time)',
  },
  {
    id: 'collision_range_filter',
    category: 'host-collisions',
    description: 'range and filter return JSON arrays with Risu mode semantics',
    template:
      '{{range::[1,5,2]}}|' +
      '{{filter::["a","","b","a"]::all}}|' +
      '{{filter::["a","","b","a"]::nonempty}}|' +
      '{{filter::["a","","b","a"]::unique}}',
    risuRef: 'registerCBS(range, filter)',
  },
  {
    id: 'collision_pick_stable',
    category: 'host-collisions',
    description: 'pick and rollp derive deterministic hash values from charId, chatId, and message count',
    template: '{{pick::alpha::beta::gamma}}|{{pick::alpha,beta,gamma}}|{{rollp::2d6}}',
    risuRef: 'registerCBS(pick, rollp)',
    messages: MULTI_TURN_MESSAGES,
  },
  {
    id: 'collision_min_max_sum',
    category: 'host-collisions',
    description: 'min, max, and sum coerce NaN to 0 and accept single array argument',
    template: '{{min::3::bad::1}}|{{max::-5::bad::-2}}|{{sum::1::bad::4}}|{{sum::[2,3,5]}}',
    risuRef: 'registerCBS(min, max, sum)',
  },
  {
    id: 'collision_roll_edges',
    category: 'host-collisions',
    description: 'roll handles bare call, zero sides, single side, and NdS notation',
    template: '{{roll}}|{{roll::0}}|{{roll::1}}|{{roll::20}}|{{roll::2d6}}',
    risuRef: 'registerCBS(roll)',
  },
  {
    id: 'collision_random_comma_and_args',
    category: 'host-collisions',
    description: 'random splits comma list, handles multiple args, and parses JSON arrays',
    template: '{{random::one,two,three}}|{{random::one::two::three}}|{{random::["x","y","z"]}}',
    risuRef: 'registerCBS(random)',
  },
  {
    id: 'collision_logic_and_compare',
    category: 'host-collisions',
    description: 'logic and numeric comparison macros return 1 or 0 with exact Risu rules',
    template:
      '{{all::1::1::1}}|{{all::1::0}}|{{any::0::1}}|{{any::["0","1"]}}|{{any::[0,1]}}|' +
      '{{and::1::1::0}}|{{or::0::0::1}}|{{not::true}}|{{not::1}}|' +
      '{{greater::5::3}}|{{less::2::9}}|{{greaterequal::4::4}}|{{lessequal::4::3}}',
    risuRef: 'registerCBS(all, any, and, or, not, greater, less, greaterequal, lessequal)',
  },
  {
    id: 'collision_trim_length_contains',
    category: 'host-collisions',
    description: 'trim, length, and case-sensitive contains match Risu',
    template: '[{{trim::  hi  }}]|{{length::hello}}|{{contains::abcdef::cd}}|{{contains::abcdef::CD}}',
    risuRef: 'registerCBS(trim, length, contains)',
  },
  {
    id: 'collision_xor_roundtrip',
    category: 'host-collisions',
    description: 'xor and xordecrypt round-trip UTF-8 strings',
    template: '{{xordecrypt::{{xor::secret-text}}}}',
    risuRef: 'registerCBS(xor, xordecrypt)',
  },
  {
    id: 'collision_calc_expressions',
    category: 'host-collisions',
    description: 'calc shortcut evaluates arithmetic, $var, @global, and null comparisons',
    template: '{{? 2 + 3 * 4}}|{{? $score + @toggle_bonus}}|{{? null=0}}|{{? null<=2}}|{{? !(0=0)}}|{{? (1=1)+(1=2)}}',
    risuRef: 'matcher calc shortcut and calcString',
    vars: {
      local: { score: '7' },
      global: { toggle_bonus: '5' },
    },
  },

  {
    id: 'frame_greeting_only_chat',
    category: 'message-frame',
    description: 'greeting-only chat has lastmessageid -1 and excludes greeting from previous_chat_log',
    template: 'id={{lastmessageid}}|p0={{previous_chat_log::0}}|last={{lastmessage}}|pchar={{previouscharchat}}',
    risuRef: 'registerCBS(lastmessageid, previouschatlog, lastmessage, previouscharchat)',
    character: { firstMessage: 'Opening greeting' },
    messages: [],
  },
  {
    id: 'frame_multi_turn_chat',
    category: 'message-frame',
    description: 'multi-turn chat indexes non-greeting messages from 0 and returns Out of range on invalid indices',
    template:
      'id={{lastmessageid}}|' +
      'p0={{previous_chat_log::0}}|' +
      'p1={{previous_chat_log::1}}|' +
      'p2={{previous_chat_log::2}}|' +
      'prev={{previous_chat_log::{{? {{lastmessageid}}-1}}}}|' +
      'neg={{previous_chat_log::-1}}|' +
      'nan={{previous_chat_log::abc}}|' +
      'oob={{previous_chat_log::9}}',
    risuRef: 'registerCBS(lastmessageid, previouschatlog)',
    character: { firstMessage: 'Opening greeting' },
    messages: MULTI_TURN_MESSAGES,
  },

  {
    id: 'var_tempvar_within_pass',
    category: 'variables-and-scoping',
    description: 'tempvar and gettempvar read, overwrite, and clear within one parser pass',
    template: '{{settempvar::acc::start}}{{tempvar::acc}}|{{gettempvar::acc}}|{{settempvar::acc::next}}{{tempvar::acc}}|{{settempvar::acc}}{{tempvar::acc}}',
    risuRef: 'registerCBS(settempvar, tempvar)',
  },
  {
    id: 'var_setvar_literal_in_prompt_pass',
    category: 'variables-and-scoping',
    description: 'setvar and addvar stay literal and do not mutate chat vars without runVar',
    template: '{{setvar::stage::9}}|{{addvar::score::5}}|{{getvar::stage}}|{{getvar::score}}',
    risuRef: 'registerCBS(setvar, addvar) with runVar false',
    vars: { local: { stage: '1', score: '10' } },
  },
  {
    id: 'var_precedence_chat_char_preset_null',
    category: 'variables-and-scoping',
    description: 'getvar falls back from chat to character defaults to preset defaults to literal null',
    template: 'chat={{getvar::v_chat}}|char={{getvar::v_char}}|preset={{getvar::v_preset}}|missing={{getvar::v_missing}}|gmissing={{getglobalvar::toggle_unset}}',
    risuRef: 'getChatVar and getGlobalChatVar precedence',
    vars: {
      local: { v_chat: 'from-chat' },
      charDefaults: 'v_chat=from-char\nv_char=from-char',
      presetDefaults: 'v_chat=from-preset\nv_char=from-preset\nv_preset=from-preset',
    },
  },

  {
    id: 'position_literal_in_pure_cbs',
    category: 'position-slots',
    description: 'pure risuChatParser leaves position macro literal because position is doc_only',
    template: 'A{{position::slot1}}B',
    risuRef: 'registerCBS(position) doc_only in risuChatParser',
  },
  {
    id: 'position_pt_pre_cbs_eval',
    category: 'position-slots',
    description: 'position expansion runs before CBS so macros inside pt_ lore execute',
    template: 'Val={{position::ep1}}',
    risuRef: 'sendChat resolvePosition before risuChatParser',
    positionPt: { ep1: '{{? 2 + 3}}' },
  },
  {
    id: 'position_pt_nested_depth5',
    category: 'position-slots',
    description: 'nested position placeholders expand up to depth 5 before CBS parsing',
    template: '{{position::p1}}',
    risuRef: 'sendChat resolvePosition maxDepth 5',
    positionPt: {
      p1: '{{position::p2}}',
      p2: '{{position::p3}}',
      p3: '{{position::p4}}',
      p4: '{{position::p5}}',
      p5: 'DEPTH5-{{? 6 * 7}}',
    },
  },
  {
    id: 'position_pt_self_loop_stripped',
    category: 'position-slots',
    description: 'recursive position cycle stops at depth 5 and strips remaining placeholder',
    template: 'X{{position::loop}}Y',
    risuRef: 'sendChat resolvePosition cycle termination',
    positionPt: { loop: '{{position::loop}}' },
  },
];

export const tier2Cases: readonly Tier2ParityInput[] = [
  {
    id: 't2_description_raw_vs_resolved_empty',
    category: 'description-composition',
    description: 'raw non-empty personality emits header even when CBS resolves empty while raw empty scenario is omitted',
    risuRef: 'sendChat description composition and getDescriptionPrompts',
    character: {
      name: 'Aria',
      desc: 'Base profile for {{char}}.',
      personality: '{{getvar::empty_trait}}',
      scenario: '',
    },
    scriptstate: { empty_trait: '' },
    promptTemplate: [
      { type: 'description', role2: 'user', innerFormat: '<Profile>\n{{slot}}\n</Profile>' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Hello' }],
  },
  {
    id: 't2_description_full_and_desc_lore',
    category: 'description-composition',
    description: 'description combines desc, personality, scenario and applies role2 only to base description while innerFormat wraps desc lore',
    risuRef: 'sendChat getDescriptionPrompts and before_desc/after_desc lore',
    character: {
      name: 'Aria',
      desc: 'Herbalist in the valley.',
      personality: 'Calm and observant.',
      scenario: 'Evening rain at the shop.',
    },
    lorebook: [
      { key: '', content: '@@position before_desc\nBefore header lore.', insertorder: 10, alwaysActive: true },
      { key: '', content: '@@position after_desc\nAfter footer lore.', insertorder: 20, alwaysActive: true },
    ],
    promptTemplate: [
      { type: 'description', role2: 'user', innerFormat: '[DESC]\n{{slot}}\n[/DESC]' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Hello' }],
  },
  {
    id: 't2_description_all_empty_inner_format',
    category: 'description-composition',
    description: 'all-empty character fields still create a base description prompt so non-empty innerFormat renders',
    risuRef: 'sendChat baseDescriptionPrompt creation',
    character: {
      name: 'Aria',
      desc: '',
      personality: '',
      scenario: '',
    },
    promptTemplate: [
      { type: 'description', role2: 'system', innerFormat: '<Card>{{slot}}</Card>' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Ping' }],
  },
  {
    id: 't2_persona_slot_single_fill_and_cbs_order',
    category: 'slot-and-inner-format',
    description: 'persona innerFormat parses CBS first and replaces only the first slot occurrence',
    risuRef: 'sendChat persona innerFormat single replace',
    character: { name: 'Aria', desc: 'Guide' },
    userName: 'Traveler',
    personaPrompt: 'Wanderer score {{? 1 + 1}}',
    promptTemplate: [
      { type: 'persona', role2: 'user', innerFormat: '[{{? 2 + 3}}:{{slot}}/{{slot}}]' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Go' }],
  },
  {
    id: 't2_persona_three_way_gated_placement',
    category: 'slot-and-inner-format',
    description: 'three persona items gated by toggle select exactly one placement',
    risuRef: 'sendChat persona conditional innerFormat gating',
    character: { name: 'Aria', desc: 'Guide' },
    userName: 'Traveler',
    personaPrompt: 'Northern scout.',
    globalVars: { toggle_placement: '2' },
    promptTemplate: [
      { type: 'persona', role2: 'user', innerFormat: '{{#if {{? {{getglobalvar::toggle_placement}}=0}}}}INLINE:{{slot}}{{/if}}' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
      { type: 'persona', role2: 'system', innerFormat: '{{#if_pure {{? {{getglobalvar::toggle_placement}}=2}}}}TOP:{{slot}}{{/if_pure}}' },
      { type: 'persona', role2: 'system', innerFormat: '{{#if {{? {{getglobalvar::toggle_placement}}=3}}}}BOTTOM:{{slot}}{{/if}}' },
    ],
    messages: [{ role: 'user', content: 'Look around' }],
  },
  {
    id: 't2_authornote_default_text_fallback',
    category: 'slot-and-inner-format',
    description: 'authornote uses defaultText when chat note is empty and applies role2',
    risuRef: 'sendChat authornote defaultText fallback',
    character: { name: 'Aria', desc: 'Guide' },
    chatNote: '',
    promptTemplate: [
      { type: 'authornote', role2: 'user', innerFormat: '<Note>{{slot}}</Note>', defaultText: 'Default pacing note' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Continue' }],
  },
  {
    id: 't2_authornote_chat_note_overrides_default',
    category: 'slot-and-inner-format',
    description: 'active chat author note overrides defaultText and parses CBS before slot fill',
    risuRef: 'sendChat authornote active chat note',
    character: { name: 'Aria', desc: 'Guide' },
    chatNote: 'Focus on {{char}}',
    promptTemplate: [
      { type: 'authornote', role2: 'system', innerFormat: '<Note>{{slot}}</Note>', defaultText: 'Unused default' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Continue' }],
  },
  {
    id: 't2_position_pt_slots_pre_cbs_depth5_and_order',
    category: 'position-slots',
    description: 'active pt_ lore fills position slots in order before CBS, supports depth-5 nesting, strips cycles, and stays out of normal lorebook',
    risuRef: 'sendChat loadLoreBookV3Prompt and resolvePosition',
    character: { name: 'Aria', desc: 'Guide' },
    lorebook: [
      { key: '', content: 'Normal lore entry', insertorder: 50, alwaysActive: true },
      { key: '', content: '@@position pt_ep1\n{{position::ep2}}', insertorder: 10, alwaysActive: true },
      { key: '', content: '@@position pt_ep2\n{{position::ep3}}', insertorder: 12, alwaysActive: true },
      { key: '', content: '@@position pt_ep3\n{{position::ep4}}', insertorder: 14, alwaysActive: true },
      { key: '', content: '@@position pt_ep4\n{{position::ep5}}', insertorder: 16, alwaysActive: true },
      { key: '', content: '@@position pt_ep5\nSum={{? 2 + 3}}', insertorder: 20, alwaysActive: true },
      { key: '', content: '@@position pt_list\nOrder-10', insertorder: 10, alwaysActive: true },
      { key: '', content: '@@position pt_list\nOrder-30', insertorder: 30, alwaysActive: true },
      { key: '', content: '@@position pt_loop\n{{position::loop}}', insertorder: 15, alwaysActive: true },
      { key: 'secret_trigger', content: '@@position pt_gated\nHidden secret', insertorder: 40, alwaysActive: false },
    ],
    promptTemplate: [
      {
        type: 'plain',
        type2: 'normal',
        role: 'system',
        text: 'A={{position::ep1}}|L={{position::list}}|C={{position::loop}}|G={{position::gated}}|M={{position::missing}}',
      },
      { type: 'lorebook' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Ordinary message' }],
  },
  {
    id: 't2_cross_block_tempvar_reset_and_setvar_literal',
    category: 'variables-and-scoping',
    description: 'tempvar resets between promptTemplate blocks and prompt-block setvar stays literal without mutating chat state',
    risuRef: 'sendChat per-block risuChatParser tempVar scope and runVar false',
    character: { name: 'Aria', desc: 'Guide' },
    scriptstate: { persisted: '10' },
    promptTemplate: [
      {
        type: 'plain',
        type2: 'normal',
        role: 'system',
        text: 'B1={{settempvar::tmp::from1}}{{tempvar::tmp}}|W={{setvar::persisted::99}}',
      },
      {
        type: 'plain',
        type2: 'normal',
        role: 'user',
        text: 'B2=tmp[{{tempvar::tmp}}]|persisted[{{getvar::persisted}}]',
      },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Check vars' }],
  },
  {
    id: 't2_message_frame_multi_slice_chat_and_global_note',
    category: 'message-frame',
    description: 'multi-slice chat ranges, greeting-excluded message frame macros, replaceGlobalNote, and postEndInnerFormat assemble in order',
    risuRef: 'sendChat chat ranges, globalNote replace, and postEverything',
    character: {
      name: 'Aria',
      desc: 'Guide',
      firstMessage: 'Greeting excluded from frame',
      replaceGlobalNote: 'Wrapped({{original}})',
    },
    postEndInnerFormat: 'Final end directive',
    promptTemplate: [
      {
        type: 'plain',
        type2: 'main',
        role: 'system',
        text: 'Head id={{lastmessageid}} prev={{previous_chat_log::{{? {{lastmessageid}}-1}}}}',
      },
      { type: 'chat', rangeStart: 0, rangeEnd: -2 },
      { type: 'plain', type2: 'normal', role: 'bot', text: '<Recent>' },
      { type: 'chat', rangeStart: -2, rangeEnd: -1 },
      { type: 'plain', type2: 'normal', role: 'user', text: '<Current>' },
      { type: 'chat', rangeStart: -1, rangeEnd: 'end' },
      { type: 'plain', type2: 'globalNote', role: 'system', text: 'BaseGlobal {{char}}' },
      { type: 'postEverything' },
    ],
    messages: [
      { role: 'user', content: 'Turn 0 user' },
      { role: 'assistant', content: 'Turn 1 bot' },
      { role: 'user', content: 'Turn 2 user' },
      { role: 'assistant', content: 'Turn 3 bot' },
    ],
  },
  {
    id: 't2_dynamic_toggle_loop_and_when_modes',
    category: 'dynamic-and-nested',
    description: 'multi-block preset combines each toggle scan, when modes, and templateDefaultVariables fallback',
    risuRef: 'sendChat multi-block CBS with toggles and templateDefaultVariables',
    character: {
      name: 'Aria',
      desc: 'Guide',
      defaultVariables: 'char_only=from-char',
    },
    templateDefaultVariables: 'char_only=from-preset\npreset_only=from-preset',
    globalVars: {
      toggle_g1: '0',
      toggle_g2: '1',
    },
    promptTemplate: [
      {
        type: 'plain',
        type2: 'normal',
        role: 'user',
        text:
          '{{settempvar::any_genre::0}}' +
          '{{#each {{array::toggle_g1::toggle_g2}} g}}' +
          '{{#if {{equal::{{getglobalvar::{{slot::g}}}}::1}}}}' +
          '{{settempvar::any_genre::1}}{{/if}}{{/each}}' +
          'scan={{tempvar::any_genre}}|' +
          'when_rtl={{#when::toggle::g2::and::not::0}}ON{{:else}}OFF{{/}}|' +
          'when_ok={{#when::1::and::toggle::g2}}ON{{:else}}OFF{{/}}|' +
          'space={{#when::keep:: 1}}T{{:else}}F{{/}}|' +
          'legacy={{#when::legacy::0}}{{settempvar::leg::1}}X{{/}}{{tempvar::leg}}|' +
          'vars={{getvar::char_only}}/{{getvar::preset_only}}',
      },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [{ role: 'user', content: 'Start' }],
  },
  {
    id: 'systemize_split',
    category: 'message-frame',
    description: 'Systemize the first slice, join the next system block and keep the last turn as a user',
    risuRef: 'sendChat, systemizeChat, pushPrompts',
    character: { name: 'Aria', desc: 'Base' },
    promptSettings: { sendChatAsSystem: true },
    promptTemplate: [
      { type: 'plain', type2: 'normal', role: 'system', text: 'Setup' },
      { type: 'chat', rangeStart: 0, rangeEnd: -1 },
      { type: 'plain', type2: 'normal', role: 'system', text: 'Between' },
      { type: 'chat', rangeStart: -1, rangeEnd: 'end', chatAsOriginalOnSystem: true },
    ],
    messages: [
      { role: 'user', content: 'Question' }, { role: 'assistant', content: 'Answer' }, { role: 'user', content: 'Again' },
    ],
  },
  {
    id: 'chatml_basic',
    category: 'message-frame',
    description: 'ChatML carries three roles with explicit, newline and space separators',
    risuRef: 'sendChat, parseChatML',
    character: { name: 'Aria', desc: 'Base' },
    promptTemplate: [
      {
        type: 'chatML',
        text: '<|im_start|>system<|im_sep|> System {{char}}<|im_end|>\n' +
          '<|im_start|>user\n Hello {{user}}<|im_end|>\n<|im_start|>assistant Reply {{? 2 + 3}}<|im_end|>',
      },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
    messages: [
      { role: 'user', content: 'Question' }, { role: 'assistant', content: 'Answer' }, { role: 'user', content: 'Again' },
    ],
  },
];
