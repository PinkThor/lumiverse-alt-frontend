/**
 * Frozen compatibility constants for the Prism dialogue-coloring core.
 *
 * Every value here is copied from the live Prism extension (v1.0.5) so that
 * storage written by the original extension stays readable, and storage written
 * by this package stays readable by the original extension.
 */

/** Chat-scoped variable holding the dialogue-color config. NEVER rename. */
export const CONFIG_VAR = 'lumi_dialogue_colors_v1';
/** Operator-scoped variable holding preferences + saved color library. */
export const GLOBAL_PREFS_VAR = 'prism_preferences_v1';
/** Chat-scoped variable holding the last transcript backup. */
export const RECOVERY_VAR = 'prism_transcript_recovery_v1';

/** Prism release this port reproduces. Written into recovery + diagnostics. */
export const PRISM_VERSION = '1.0.5';

/** `safeConfig` always returns this schema version, regardless of input. */
export const CONFIG_SCHEMA_VERSION = 14;
/** `safeGlobalState` always returns this schema version. */
export const GLOBAL_SCHEMA_VERSION = 7;
/** Transcript recovery records are schema version 1. */
export const RECOVERY_SCHEMA_VERSION = 1;

export const MAX_REGISTRY_CHARACTERS = 48;
export const MAX_ALIASES_PER_CHARACTER = 4;
export const MAX_NAME_LENGTH = 64;
export const MAX_ALIAS_LENGTH = 48;
export const MAX_PROVISIONAL_HINTS = 12;
export const MAX_INSTRUCTION_CHARS = 8000;
export const MAX_SNAPSHOT_KEYS = 128;
export const MAX_SNAPSHOTS_PER_CHAT = 8;
export const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
export const PROVISIONAL_MAX_ASSISTANT_MESSAGES = 20;
export const PROVISIONAL_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_RESOLVED_OBSERVATIONS = 400;
export const MAX_OVERRIDES = 500;
export const MAX_DISMISSED_SIGNATURES = 500;
export const MAX_HYDRATED_MESSAGES = 300;
export const MAX_LIBRARY_ALIASES = 24;
export const MAX_PREVIOUS_COLORS = 8;

/** Separator used inside composite keys (U+241F SYMBOL FOR UNIT SEPARATOR). */
export const UNIT_SEP = '\u241F';

export const ENGINE_VALUES = Object.freeze(['dom', 'hybrid', 'llm'] as const);
export type Engine = (typeof ENGINE_VALUES)[number];

export const AUTO_USER_MODES = Object.freeze(['off', 'quoted', 'whole'] as const);
export type AutoUserMode = (typeof AUTO_USER_MODES)[number];

export const ATTRIBUTION_MODES = Object.freeze(['strict', 'balanced', 'aggressive'] as const);
export type AttributionMode = (typeof ATTRIBUTION_MODES)[number];

export const THOUGHT_DETECTION_MODES = Object.freeze([
  'off',
  'italics',
  'single-quotes',
  'italics-and-single-quotes',
] as const);
export type ThoughtDetectionMode = (typeof THOUGHT_DETECTION_MODES)[number];

export const EXISTING_STYLE_POLICIES = Object.freeze(['preserve', 'enhance', 'replace'] as const);
export type ExistingStylePolicy = (typeof EXISTING_STYLE_POLICIES)[number];

export const OVERRIDE_KINDS = Object.freeze(['dialogue', 'thought', 'ignored'] as const);
export type OverrideKind = (typeof OVERRIDE_KINDS)[number];

export const BINDING_SOURCES = Object.freeze(['cortex', 'transcript', 'preset', 'generated', 'manual'] as const);
export type BindingSource = (typeof BINDING_SOURCES)[number];

export const LIBRARY_SOURCES = Object.freeze([
  'cortex',
  'transcript',
  'preset',
  'generated',
  'manual',
  'library',
] as const);

export const OBSERVATION_KINDS = Object.freeze([
  'new-speaker',
  'unknown-color',
  'color-drift',
  'speaker-conflict',
  'color-collision',
  'alias-suggestion',
  'known-speaker-color',
  'confirmed-use',
] as const);
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];

export const TAG_SOURCES = Object.freeze(['font', 'inline-style', 'bbcode', 'escaped-tag'] as const);
export type TagSource = (typeof TAG_SOURCES)[number];

/** Paint signature fallback anchor when every supplied color is invalid. */
export const DEFAULT_ANCHOR = '#B58CFF';
/** Surface color assumed when the host does not report one. */
export const DEFAULT_SURFACE = '#15131D';

/**
 * Reserved hybrid discovery palette. Order is part of the prompt contract:
 * `hybridDiscoveryPalette` filters and truncates this list to 12.
 */
export const HYBRID_DISCOVERY_PALETTE = Object.freeze([
  '#C9832E', '#D572E4', '#4FB7C5', '#E05D7B', '#7DCB5B', '#5E8DE3',
  '#E0B83F', '#B777E3', '#43B88A', '#E46F3D', '#6BC5E8', '#CF6FA8',
  '#9DBB4A', '#8A7DE8', '#E08A5B', '#5BC0A5', '#D65C5C', '#7FAEDB',
  '#C6A04A', '#A36CD5', '#55B6A7', '#E1779A', '#6F9EEA', '#D49A4A',
]);

/**
 * Verb list used by the DOM attribution grammar (`explicit()`), in the exact
 * upstream order. Note this is deliberately narrower than
 * {@link REPORTING_VERB_SOURCE}: upstream kept two lists and behaviour differs.
 */
export const VERBS = Object.freeze([
  'say', 'said', 'says', 'ask', 'asked', 'asks', 'reply', 'replied', 'replies', 'answer', 'answered', 'answers',
  'announce', 'announced', 'announces', 'observe', 'observed', 'observes', 'remark', 'remarked', 'remarks',
  'state', 'stated', 'states', 'declare', 'declared', 'declares', 'note', 'noted', 'notes',
  'explain', 'explained', 'explains', 'add', 'added', 'adds', 'continue', 'continued', 'continues',
  'whisper', 'whispered', 'whispers', 'murmur', 'murmured', 'murmurs', 'mutter', 'muttered', 'mutters',
  'breathe', 'breathed', 'breathes', 'hiss', 'hissed', 'hisses', 'growl', 'growled', 'growls',
  'drawl', 'drawled', 'drawls', 'intone', 'intoned', 'intones',
  'shout', 'shouted', 'shouts', 'yell', 'yelled', 'yells', 'cry', 'cried', 'cries',
  'call', 'called', 'calls', 'snap', 'snapped', 'snaps', 'bark', 'barked', 'barks',
  'exclaim', 'exclaimed', 'exclaims',
  'retort', 'retorted', 'retorts', 'protest', 'protested', 'protests', 'insist', 'insisted', 'insists',
  'warn', 'warned', 'warns', 'demand', 'demanded', 'demands', 'urge', 'urged', 'urges',
  'correct', 'corrected', 'corrects', 'admit', 'admitted', 'admits', 'concede', 'conceded', 'concedes',
  'agree', 'agreed', 'agrees', 'object', 'objected', 'objects', 'promise', 'promised', 'promises',
  'laugh', 'laughed', 'laughs', 'sigh', 'sighed', 'sighs', 'scoff', 'scoffed', 'scoffs',
  'groan', 'groaned', 'groans', 'repeat', 'repeated', 'repeats', 'echo', 'echoed', 'echoes',
]);

/** Verb alternation used by transcript/name extraction (wider than VERBS). */
export const REPORTING_VERB_SOURCE =
  '(?:say|said|says|ask|asked|asks|reply|replied|replies|answer|answered|answers|announce|announced|announces|observe|observed|observes|remark|remarked|remarks|state|stated|states|declare|declared|declares|note|noted|notes|explain|explained|explains|add|added|adds|continue|continued|continues|whisper|whispered|whispers|murmur|murmured|murmurs|mutter|muttered|mutters|breathe|breathed|breathes|hiss|hissed|hisses|growl|growled|growls|drawl|drawled|drawls|intone|intoned|intones|shout|shouted|shouts|yell|yelled|yells|cry|cried|cries|call|called|calls|snap|snapped|snaps|bark|barked|barks|exclaim|exclaimed|exclaims|retort|retorted|retorts|protest|protested|protests|insist|insisted|insists|warn|warned|warns|demand|demanded|demands|urge|urged|urges|correct|corrected|corrects|admit|admitted|admits|concede|conceded|concedes|agree|agreed|agrees|object|objected|objects|promise|promised|promises|laugh|laughed|laughs|sigh|sighed|sighs|scoff|scoffed|scoffs|groan|groaned|groans|repeat|repeated|repeats|echo|echoed|echoes|offer|offered|offers|assure|assured|assures)';

/** Generic field names that are never speaker identities. */
export const RESERVED_SCENE_NAMES = Object.freeze([
  'character', 'characters', 'cast', 'speaker', 'speakers', 'npc', 'npcs',
  'assistant', 'user', 'scenario', 'setting', 'scene', 'card',
]);

/** Pronouns / determiners rejected as discovered speaker names. */
export const DISCOVERY_NAME_STOPWORDS: ReadonlySet<string> = new Set([
  'i', 'me', 'my', 'mine', 'myself',
  'you', 'your', 'yours', 'yourself', 'yourselves',
  'he', 'him', 'his', 'himself',
  'she', 'her', 'hers', 'herself',
  'it', 'its', 'itself',
  'we', 'us', 'our', 'ours', 'ourselves',
  'they', 'them', 'their', 'theirs', 'themselves',
  'this', 'that', 'these', 'those',
  'a', 'an', 'the', 'someone', 'somebody', 'nobody',
  'let us', 'sometimes a', 'sometimes an', 'sometimes the',
]);

/** Function words that make a discovered name look like a prose fragment. */
export const DISCOVERY_FRAGMENT_WORDS: ReadonlySet<string> = new Set([
  'about', 'after', 'against', 'along', 'amid', 'among', 'and', 'around', 'as', 'at',
  'because', 'before', 'behind', 'below', 'beneath', 'beside', 'between', 'but', 'by',
  'despite', 'during', 'except', 'for', 'from', 'if', 'in', 'inside', 'into', 'near',
  'nor', 'of', 'off', 'on', 'onto', 'or', 'out', 'outside', 'over', 'past', 'since',
  'than', 'that', 'the', 'then', 'through', 'throughout', 'to', 'toward', 'under',
  'until', 'up', 'upon', 'when', 'where', 'while', 'with', 'within', 'without',
]);

/** Name particles allowed in lowercase inside a proper name. */
export const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'da', 'de', 'del', 'della', 'di', 'du', 'la', 'le', 'of', 'the', 'van', 'von',
]);

/**
 * Style/class/data contract. These strings are load-bearing: host CSS and any
 * downstream frontend select on them, so they are exported rather than inlined.
 */
export const CSS_CONTRACT = Object.freeze({
  paintClass: 'ldc-prism-paint',
  segmentClass: 'ldc-prism-segment',
  unpaintedClass: 'ldc-prism-unpainted',
  dialogueClass: 'ldc-dom-dialogue',
  thoughtClass: 'ldc-dom-thought',
  inlineColorClass: 'ldc-inline-color',
  reviewingClass: 'ldc-prism-reviewing',
  tapSelectedClass: 'ldc-prism-tap-selected',
  personaWrapperAttr: 'data-prism-persona-wrapper',
  varColor: '--ldc-color',
  varFallback: '--ldc-fallback',
  varGradient: '--ldc-gradient',
  dataPaint: 'data-prism-paint',
  dataSpeaker: 'data-prism-speaker',
  dataKind: 'data-prism-kind',
  dataSource: 'data-prism-source',
  dataConfidence: 'data-prism-confidence',
  dataConfidenceLevel: 'data-prism-confidence-level',
  dataMessageId: 'data-prism-message-id',
  dataSegmentId: 'data-prism-segment-id',
  dataNeedsColor: 'data-prism-needs-color',
  dataUnresolvedReason: 'data-prism-unresolved-reason',
  dataHybridDeferred: 'data-prism-hybrid-deferred',
  dataDoubleTap: 'data-prism-double-tap',
  dataOriginalColor: 'data-prism-original-color',
  dataStreaming: 'data-prism-streaming',
  dataEnabled: 'data-prism-enabled',
  dataPersonaWrapper: 'data-prism-persona-wrapper',
  dataToolbarButton: 'data-prism-toolbar-button',
} as const);

/** Registry interchange format markers. Part of the exported JSON contract. */
export const REGISTRY_EXPORT_FORMAT = 'prism-registry';
export const REGISTRY_EXPORT_VERSION = 1;

/** Confidence threshold under which a segment is treated as "uncertain". */
export const LOW_CONFIDENCE_THRESHOLD = 0.7;
/** Hybrid defers local paint below this confidence unless the source is manual. */
export const HYBRID_DEFER_THRESHOLD = 0.68;
