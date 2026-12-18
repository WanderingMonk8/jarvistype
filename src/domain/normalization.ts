import type { GlossaryEntry } from './glossary'
import { areSpeechPhoneticNeighbors } from './phonetics'

export interface SpellingLearningCandidate {
  canonical: string
  spokenVariant: string
}

export interface DeterministicNormalization {
  text: string
  changed: boolean
  reasons: string[]
  learningCandidates: SpellingLearningCandidate[]
  ambiguities: string[]
  authoritativePunctuationLiterals: string[]
  authoritativePunctuationMarks: string[]
}

export interface ContextualCommandRecovery {
  text: string
  reasons: string[]
}

export interface QualifiedAsInNormalization {
  text: string
  changed: boolean
}

export const SPOKEN_PUNCTUATION_COMMAND_PHRASES = [
  'new paragraph',
  'new line',
  'open parenthesis',
  'open paren',
  'close parenthesis',
  'close paren',
  'open bracket',
  'close bracket',
  'begin bracket',
  'end bracket',
  'question mark',
  'exclamation',
  'exclamation mark',
  'exclamation point',
  'semicolon',
  'semi colon',
  'semi-colon',
  'comma',
  'colon',
  'full stop',
  'period',
  'ellipsis',
  'dot dot dot',
  'three dots',
  'em dash',
  'en dash',
  'hyphen',
  'dash',
  'apostrophe',
  'asterisk',
  'open quote',
  'close quote',
  'open quotes',
  'close quotes',
  'quote',
  'quotation',
  'open quotation',
  'close quotation',
  'open quotations',
  'close quotations',
  'open single quote',
  'close single quote',
  'open single quotes',
  'close single quotes',
  'single quote',
  'single quotation',
  'open single quotation',
  'close single quotation',
  'open single quotations',
  'close single quotations',
  'open quotation mark',
  'close quotation mark',
  'open quotation marks',
  'close quotation marks',
  'open double quotation mark',
  'close double quotation mark',
  'open double quotation marks',
  'close double quotation marks',
  'open single quotation mark',
  'close single quotation mark',
  'open single quotation marks',
  'close single quotation marks',
  'open parentheses',
  'close parentheses',
  'open parens',
  'close parens',
  'open round bracket',
  'close round bracket',
  'open round brackets',
  'close round brackets',
  'open square bracket',
  'close square bracket',
  'open square brackets',
  'close square brackets',
  'open brackets',
  'close brackets',
  'open angle brackets',
  'close angle brackets',
  'open braces',
  'close braces',
  'open curly braces',
  'close curly braces',
  'open curly brackets',
  'close curly brackets',
  'begin speech',
  'again speech',
  'end speech',
  'beginning speech',
  'ending speech',
  'begins speech',
  'ends speech',
  'begin single',
  'end single',
] as const

/**
 * A comma that speech-to-text places before a closing enclosure command is a
 * pause between the dictated words and the command, not part of the content.
 */
const PAUSE_BEFORE_CLOSING_ENCLOSURE = new RegExp(
  `[ \\t]*,[ \\t]*(?=\\b(?:close\\s+(?:paren(?:thesis)?s?|parenthes[ie]s|parens?|round\\s+brackets?|brackets?|square\\s+brackets?|angle\\s+brackets?|curly\\s+braces?|curly\\s+brackets?|braces?)|end\\s+(?:brackets?|angle\\s+brackets?))\\b)`,
  'giu',
)

const PUNCTUATION: Array<[RegExp, string, string]> = [
  [/\bnew paragraph\b([.,;:!?…—–-]*)/gi, '\n\n', 'new paragraph'],
  [/\bnew line\b([.,;:!?…—–-]*)/gi, '\n', 'new line'],
  [/\bopen (?:parenthes[ie]s|parens?|round\s+brackets?)\b([.,;:!?…—–-]*)/gi, '(', 'open parenthesis'],
  [/\bclose (?:parenthes[ie]s|parens?|round\s+brackets?)\b([.,;:!?…—–-]*)/gi, ')', 'close parenthesis'],
  [/\bopen (?:square\s+)?brackets?\b([.,;:!?…—–-]*)/gi, '[', 'open bracket'],
  [/\bclose (?:square\s+)?brackets?\b([.,;:!?…—–-]*)/gi, ']', 'close bracket'],
  [/\bbegin brackets?\b([.,;:!?…—–-]*)/gi, '<', 'begin bracket'],
  [/\bend brackets?\b([.,;:!?…—–-]*)/gi, '>', 'end bracket'],
  [/\bopen angle brackets?\b([.,;:!?…—–-]*)/gi, '<', 'open angle bracket'],
  [/\bclose angle brackets?\b([.,;:!?…—–-]*)/gi, '>', 'close angle bracket'],
  [/\bbegin angle brackets?\b([.,;:!?…—–-]*)/gi, '<', 'begin angle bracket'],
  [/\bend angle brackets?\b([.,;:!?…—–-]*)/gi, '>', 'end angle bracket'],
  [/\bopen braces?\b([.,;:!?…—–-]*)/gi, '{', 'open brace'],
  [/\bclose braces?\b([.,;:!?…—–-]*)/gi, '}', 'close brace'],
  [/\bopen curly braces?\b([.,;:!?…—–-]*)/gi, '{', 'open curly brace'],
  [/\bclose curly braces?\b([.,;:!?…—–-]*)/gi, '}', 'close curly brace'],
  [/\bopen curly brackets?\b([.,;:!?…—–-]*)/gi, '{', 'open curly bracket'],
  [/\bclose curly brackets?\b([.,;:!?…—–-]*)/gi, '}', 'close curly bracket'],
  [/\bopen quotation marks?\b([.,;:!?…—–-]*)/gi, '“', 'open quotation mark'],
  [/\bclose quotation marks?\b([.,;:!?…—–-]*)/gi, '”', 'close quotation mark'],
  [/\bopen double quotation marks?\b([.,;:!?…—–-]*)/gi, '“', 'open double quotation mark'],
  [/\bclose double quotation marks?\b([.,;:!?…—–-]*)/gi, '”', 'close double quotation mark'],
  [/\bopen single quotation marks?\b([.,;:!?…—–-]*)/gi, '‘', 'open single quotation mark'],
  [/\bclose single quotation marks?\b([.,;:!?…—–-]*)/gi, '’', 'close single quotation mark'],
  [/\bquestion mark\b([.,;:!?…—–-]*)/gi, '?', 'question mark'],
  [/\bexclamation(?: (?:mark|point))?\b([.,;:!?…—–-]*)/gi, '!', 'exclamation mark'],
  [/\bsemi[ -]?colon\b([.,;:!?…—–-]*)/gi, ';', 'semicolon'],
  [/\bcolon\b([.,;:!?…—–-]*)/gi, ':', 'colon'],
  [/\bcomma\b([.,;:!?…—–-]*)/gi, ',', 'comma'],
  [/\bfull stop\b([.,;:!?…—–-]*)/gi, '.', 'period'],
  [/\bperiod\b([.,;:!?…—–-]*)/gi, '.', 'period'],
  [/\b(?:ellipsis|dot dot dot|three dots)\b([.,;:!?…—–-]*)/gi, '…', 'ellipsis'],
  [/\bem dash\b([.,;:!?…—–-]*)/gi, '—', 'em dash'],
  [/\ben dash\b([.,;:!?…—–-]*)/gi, '–', 'en dash'],
  [/\bhyphen\b([.,;:!?…—–-]*)/gi, '-', 'hyphen'],
  [/\bdash\b([.,;:!?…—–-]*)/gi, '—', 'em dash'],
  [/\bapostrophe\b([.,;:!?…—–-]*)/gi, '’', 'apostrophe'],
  [/\basterisk\b([.,;:!?…—–-]*)/gi, '*', 'asterisk'],
]

/**
 * A spoken mark that replaces the boundary (“dash”, “question mark”, “comma”, …)
 * replaces the period that speech-to-text placed before it. Other terminal marks
 * stay, since combinations such as “?!” are explicit and intentional.
 */
const TERMINAL_BEFORE_BOUNDARY_COMMAND = new RegExp(
  '\\.+(?=\\s*\\b(?:question mark|exclamation(?: (?:mark|point))?|ellipsis|dot dot dot|three dots|em dash|en dash|hyphen|dash|semi[ -]?colon|colon|comma)\\b)',
  'giu',
)

const SPOKEN_PUNCTUATION_TERM_SOURCE =
  'open single quotation marks?|close single quotation marks?|open single quotations?|close single quotations?|open single quotes?|close single quotes?|open double quotation marks?|close double quotation marks?|open quotation marks?|close quotation marks?|open quotations?|close quotations?|open quotes?|close quotes?|single quotation marks?|quotation marks?|single quotations?|single quotes?|quotations?|quotes?|beginning speech|ending speech|begins speech|ends speech|begin speech|again speech|end speech|begin single|end single|new paragraph|new line|open (?:parenthes[ie]s|parens?|round\\s+brackets?)|close (?:parenthes[ie]s|parens?|round\\s+brackets?)|open (?:square\\s+)?brackets?|close (?:square\\s+)?brackets?|begin brackets?|end brackets?|open angle brackets?|close angle brackets?|begin angle brackets?|end angle brackets?|open braces?|close braces?|open curly braces?|close curly braces?|open curly brackets?|close curly brackets?|question mark|exclamation(?: (?:mark|point))?(?!\\s+(?:mark|point)\\b)|semi[ -]?colon|colon|comma|full stop|period|ellipsis|dot dot dot|three dots|em dash|en dash|hyphen|dash|apostrophe|asterisk'

const LITERAL_PUNCTUATION_CONTEXTS: RegExp[] = [
  /\bperiod(?=\s+(?:of|piece|drama|costume|between|during|when|where|in|was|is|lasted|ended|began)\b)/gi,
  /\btime\s+period\b/gi,
  /\bdash(?=\s+(?:of|to|for|toward|through|across)\b)/gi,
  /\b(?:mad|quick|hundred-meter)\s+dash\b/gi,
  /\bcolon(?=\s+(?:cancer|health|screening|surgery|disease|pain|care)\b)/gi,
  /\b(?:begin|end)\s+bracket\b(?=\s+(?:play|tournament|competition|round|stage|season|game|match|format|system|structure)\b)/gi,
  /\b(?:quotes?|quotations?)(?=\s+(?:from|by|about|of)\b)/gi,
  /\b(?:please|to|I|we|you|they|he|she|and)\s+(?:quotes?|quotations?)\b/gi,
  /\b(?:brief|long|short|difficult|historical|modern|colonial|same|previous|current)\s+period\b/gi,
  /\b(?:Oxford|serial)\s+comma\b/gi,
  /\bpossessive\s+apostrophe\b/gi,
  new RegExp(
    `\\b(?:a|an|the|this|that|these|those|my|your|his|her|our|their|its|another|each|every)\\s+(?:${SPOKEN_PUNCTUATION_TERM_SOURCE})\\b`,
    'gi',
  ),
  new RegExp(
    `\\b(?:${SPOKEN_PUNCTUATION_TERM_SOURCE})\\b(?=\\s+(?:word|words|phrase|term|command|symbol|character|punctuation|mark|is|are|was|were|means|refers|appears|appeared|follows|followed|begins|starts|ends|contains|discusses|describes|explains|has|looks|seems|should|must|can|of|in|from|by|about|notation|key|item|range|products|code|text|separated)\\b)`,
    'gi',
  ),
]

const COMMAND_SIGNAL_WORDS = [
  'period',
  'comma',
  'colon',
  'semicolon',
  'question',
  'exclamation',
  'ellipsis',
  'dash',
  'hyphen',
  'quotation',
  'quote',
  'paragraph',
  'speech',
  'apostrophe',
  'asterisk',
  'parenthesis',
  'bracket',
]

function withinEditDistance(left: string, right: string, maximum: number): boolean {
  if (Math.abs(left.length - right.length) > maximum) return false
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row]
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        previous[column]! + 1,
        current[column - 1]! + 1,
        previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1),
      )
    }
    previous = current
  }
  return previous[right.length]! <= maximum
}

/**
 * True when text still contains a word that looks like an unresolved spoken command,
 * either exactly or with a small transcription error. Used to decide whether the
 * contextual provider pass can add anything; false positives only cost time.
 */
export function hasUnresolvedCommandSignal(text: string): boolean {
  // Known mishearing of “new paragraph”, which the provider prompt also documents.
  if (/\bpair\s+of\s+graphs?\b/iu.test(text)) return true
  // Common split-word recognition of “asterisk”; contextual classification still
  // decides whether it is a command or ordinary prose.
  if (/\baster\s+risk\b/iu.test(text)) return true
  for (const match of text.matchAll(/\p{L}+/gu)) {
    const word = match[0].toLocaleLowerCase()
    if (COMMAND_SIGNAL_WORDS.includes(word)) return true
    if (word.length < 5) continue
    const maximum = word.length >= 8 ? 2 : 1
    if (COMMAND_SIGNAL_WORDS.some((command) => withinEditDistance(word, command, maximum)))
      return true
  }
  return false
}

// Only these four casing words are dictation casing commands. The phrase after the word is the
// target: "I look to the capitalized white hawk" → "I look to the White Hawk".
const CASING_COMMAND_PATTERN =
  /\b(capitalized|lowercase|uppercase|all caps)[ \t]*[.,;:!?…—–-]*[ \t]+((?:[\p{L}\p{M}\d'’-]+[ \t]*){1,4}?)(?=[.!?,;:]|\n|$)/giu

function titleCaseWords(value: string): string {
  return value.replace(/\p{L}[\p{L}\p{M}]*(?:['’]\p{L}+)*/gu, (word) => {
    const index = word.search(/\p{L}/u)
    return `${word.slice(0, index)}${word[index]!.toLocaleUpperCase()}${word.slice(index + 1)}`
  })
}

/** Finds article-prefixed casing cues left untouched by the local prose safeguard. */
export function findArticleCasingCandidates(text: string): Array<{ start: number; end: number; cue: string; target: string }> {
  const candidates: Array<{ start: number; end: number; cue: string; target: string }> = []
  const pattern = /\b(?:a|an)\s+(capitalized|lowercase|uppercase|all caps)[ \t]*[.,;:!?…—–-]*[ \t]+([\p{L}\p{M}][\p{L}\p{M}\d'’-]*)(?=[.!?,;:]|\s|$)/giu
  for (const match of text.matchAll(pattern)) {
    const target = match[2]!
    if (CASING_TARGET_STOPWORDS.has(target.toLocaleLowerCase())) continue
    candidates.push({ start: match.index! + match[0].indexOf(match[1]!), end: match.index! + match[0].length, cue: match[1]!, target })
  }
  return candidates
}

export function renderArticleCasingCandidate(cue: string, target: string): string {
  const command = cue.toLocaleLowerCase()
  if (command === 'lowercase') return target.toLocaleLowerCase()
  if (command === 'uppercase' || command === 'all caps') return target.toLocaleUpperCase()
  return titleCaseWords(target)
}

// Words that make a casing word prose rather than a command: "a lowercase letter", "in all caps",
// "the word uppercase", "they capitalized the company".
const CASING_PROSE_PRECEDERS = new Set([
  'a',
  'an',
  'in',
  'as',
  'word',
  'words',
  'phrase',
  'term',
  'command',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'i',
  'you',
  'he',
  'she',
  'we',
  'they',
  'it',
])
// Function words that cannot appear in a casing target phrase; their presence means the phrase
// runs into the rest of a sentence.
const CASING_TARGET_STOPWORDS = new Set([
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'and',
  'or',
  'but',
  'so',
  'if',
  'then',
  'that',
  'which',
  'who',
  'when',
  'where',
  'while',
  'because',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'by',
  'from',
  'as',
  'it',
  'they',
  'them',
  'he',
  'she',
  'we',
  'us',
  'you',
  'i',
  'me',
  'letter',
  'letters',
  'word',
  'words',
  'text',
  'phrase',
  'phrases',
  'type',
])

function applySpokenCasingCommands(text: string): string {
  return text.replace(
    CASING_COMMAND_PATTERN,
    (whole: string, cue: string, phrase: string, offset: number, source: string) => {
      const before = source.slice(0, offset)
      // A casing word that opens a sentence is ordinary prose ("Lowercase remains lowercase").
      if (/(?:^|[.!?]["'”’]?|\n)\s*$/u.test(before) && !/^[^\p{L}]*[.,;:!?…—–-]/u.test(whole.slice(cue.length))) return whole
      const previous = before.match(/(\p{L}[\p{L}\p{M}'’-]*)[ \t]*$/u)?.[1]?.toLocaleLowerCase()
      if (previous && CASING_PROSE_PRECEDERS.has(previous)) return whole
      const target = phrase.trim()
      const words = target.split(/\s+/u).map((word) => word.toLocaleLowerCase())
      if (words.some((word) => CASING_TARGET_STOPWORDS.has(word))) return whole
      const command = cue.toLocaleLowerCase()
      if (command === 'uppercase' || command === 'all caps') return target.toLocaleUpperCase()
      if (command === 'lowercase') return target.toLocaleLowerCase()
      return titleCaseWords(target)
    },
  )
}
export function normalizeDeterministically(
  raw: string,
  glossary: readonly GlossaryEntry[],
  options: { capitalizeOpening?: boolean; compactUppercaseSpelling?: boolean } = {},
): DeterministicNormalization {
  const protectedLiterals: string[] = []
  let text = raw.replace(
    new RegExp(
      `\\b(?:literal|the\\s+(?:word|words|phrase))\\s+(${SPOKEN_PUNCTUATION_TERM_SOURCE})\\b`,
      'gi',
    ),
    (_, word: string) => {
      const normalizedWord = word.toLowerCase().replace(/^semi[ -]?colon$/, 'semicolon')
      const index = protectedLiterals.push(normalizedWord) - 1
      return `\uE000${index}\uE001`
    },
  )
  const reasons: string[] = []
  const authoritativePunctuationMarks: string[] = []
  const deduplicatedTerminalMarks = removeRedundantProviderTerminalMarks(text)
  if (deduplicatedTerminalMarks !== text) reasons.push('provider terminal punctuation')
  text = deduplicatedTerminalMarks
  const deduplicatedTerminalPunctuation = removeRedundantTerminalPunctuationCommands(text)
  if (deduplicatedTerminalPunctuation !== text) reasons.push('provider terminal punctuation')
  text = deduplicatedTerminalPunctuation
  const deduplicatedDashes = removeRedundantProviderDashes(text)
  if (deduplicatedDashes !== text) reasons.push('provider dash')
  text = deduplicatedDashes
  text = normalizeApostrophesInsideExplicitSpelling(text)
  const explicitPunctuation = replaceExplicitPunctuationCommands(text)
  text = explicitPunctuation.text
  reasons.push(...explicitPunctuation.reasons)
  authoritativePunctuationMarks.push(...explicitPunctuation.marks)
  const learningCandidates: SpellingLearningCandidate[] = []
  const spelling = replaceExplicitSpelling(text, options.compactUppercaseSpelling === true)
  text = spelling.text
  if (spelling.learningCandidates.length) reasons.push('explicit spelling')
  learningCandidates.push(...spelling.learningCandidates)

  const quotation = replaceSpokenQuotationCommands(
    text,
    protectedLiterals.some((literal) =>
      /\b(?:(?:single\s+)?(?:quotes?|quotations?)|(?:begin(?:ning|s)?|again)\s+speech|end(?:ing|s)?\s+speech|begin\s+single|end\s+single)\b/iu.test(
        literal,
      ),
    ),
  )
  text = quotation.text
  if (quotation.marks.length) reasons.push(...quotation.reasons)
  authoritativePunctuationMarks.push(...quotation.marks)
  for (const pattern of LITERAL_PUNCTUATION_CONTEXTS) {
    text = text.replace(pattern, (literal: string) => {
      const index = protectedLiterals.push(literal) - 1
      return `\uE000${index}\uE001`
    })
  }

  const restoredSentenceBoundaries = restoreHighConfidenceSentenceBoundaries(text)
  if (restoredSentenceBoundaries.count) reasons.push('missing sentence boundary')
  for (let index = 0; index < restoredSentenceBoundaries.count; index += 1)
    authoritativePunctuationMarks.push('.')
  text = restoredSentenceBoundaries.text

  text = text.replace(TERMINAL_BEFORE_BOUNDARY_COMMAND, '')
  // The comma a speaker's pause puts before the closing bracket is not part of
  // the enclosed words: "open bracket, abcd, close bracket" must close at "abcd".
  text = text.replace(PAUSE_BEFORE_CLOSING_ENCLOSURE, ' ')
  for (const [pattern, replacement, reason] of PUNCTUATION) {
    const count = text.match(pattern)?.length ?? 0
    const next = text.replace(
      pattern,
      (_whole: string, attachedPunctuation: string, offset: number) =>
        `${replacement}${punctuationAfterSpokenCommand(text, offset, reason, attachedPunctuation)}`,
    )
    if (next !== text) reasons.push(reason)
    for (let index = 0; index < count; index += 1) authoritativePunctuationMarks.push(replacement)
    text = next
  }
  text = text.replace(
    /\uE000(\d+)\uE001/g,
    (_, index: string) => protectedLiterals[Number(index)] ?? '',
  )

  for (const entry of glossary) {
    for (const variant of [...entry.variants, ...(entry.forbidden ?? [])]) {
      if (
        !variant.trim() ||
        variant.localeCompare(entry.canonical, undefined, { sensitivity: 'accent' }) === 0
      )
        continue
      const pattern = new RegExp(`\\b${escapeRegExp(variant)}\\b`, 'gi')
      const next = text.replace(pattern, entry.canonical)
      if (next !== text) reasons.push(`glossary: ${entry.canonical}`)
      text = next
    }
  }

  const cased = applySpokenCasingCommands(text)
  if (cased !== text) reasons.push('spoken casing')
  text = spaceEmDashes(cleanupPunctuationSpacing(cased))
  const capitalized = capitalizeMessageOpenings(
    text,
    [
      ...glossary.map((entry) => entry.canonical),
      ...learningCandidates.map((candidate) => candidate.canonical),
    ],
    options.capitalizeOpening !== false,
  )
  if (capitalized !== text) reasons.push('message opening capitalization')
  text = capitalized
  return {
    text,
    changed: text !== raw,
    reasons: [...new Set(reasons)],
    learningCandidates,
    ambiguities: spelling.ambiguities,
    authoritativePunctuationLiterals: [...new Set(protectedLiterals)],
    authoritativePunctuationMarks,
  }
}

/**
 * Resolves a recording-only spelling reference such as
 * "the sheath, as in sheaf of arrows and the bow". The comma, an immediately
 * adjacent reference word, and a strong lexical/phonetic relationship are all
 * required so ordinary prose containing "as in" remains literal.
 *
 * This intentionally runs after contextual recognition: the explanatory words
 * remain available to the provider to infer the spelling, then are removed from
 * the accepted candidate without trusting the provider to classify commands.
 */
export function normalizeQualifiedAsInReferences(input: string): QualifiedAsInNormalization {
  const pattern = /([\p{L}\p{M}][\p{L}\p{M}'’-]*)\s*,\s*as\s+in\s+([\p{L}\p{M}][\p{L}\p{M}'’-]*)/giu
  let text = input
  let searchFrom = 0
  let changed = false

  while (searchFrom < text.length) {
    pattern.lastIndex = searchFrom
    const match = pattern.exec(text)
    if (!match || match.index === undefined) break
    const heard = match[1]!
    const reference = match[2]!
    const heardKey = heard.toLocaleLowerCase()
    const referenceKey = reference.toLocaleLowerCase()
    const related =
      heardKey === referenceKey ||
      areSpeechPhoneticNeighbors(heard, reference) ||
      (Math.min(heardKey.length, referenceKey.length) >= 4 &&
        heardKey.slice(0, 2) === referenceKey.slice(0, 2) &&
        withinEditDistance(heardKey, referenceKey, 2))
    if (!related) {
      searchFrom = match.index + match[0].length
      continue
    }

    const suffixStart = match.index + match[0].length
    const suffix = text.slice(suffixStart)
    // A repeated pronoun in ordinary prose ("her, as in her opinion") is not a
    // spelling reference. Require either an explanation cue or a closed command.
    if (!/^\s*(?:(?:of|for|like|meaning)\b|[,.;:!?]|$)/iu.test(suffix)) {
      searchFrom = suffixStart
      continue
    }
    const sentenceBoundary = suffix.search(/[.!?\n]/u)
    const clauseLimit = sentenceBoundary < 0 ? suffix.length : sentenceBoundary
    const clause = suffix.slice(0, clauseLimit)
    const continuation = clause.search(
      /\s+(?:and|but|so|then)\s+(?=(?:the|a|an|my|your|his|her|its|our|their|this|that|these|those|I|we|you|he|she|it|they)\b)/iu,
    )
    const commaBoundary = clause.indexOf(',')
    const explanationEnd =
      continuation >= 0
        ? suffixStart + continuation
        : commaBoundary >= 0
          ? suffixStart + commaBoundary + 1
          : suffixStart + clauseLimit
    const replacement = reference
    text = `${text.slice(0, match.index)}${replacement}${text.slice(explanationEnd)}`
    changed = true
    searchFrom = match.index + replacement.length
  }

  // Delayed references repeat the intended term later, after intervening prose:
  // “Jenga is my favorite, as in Jenga the game.” Resolve only a unique,
  // substantial exact repetition within the same sentence or clause.
  const delayed = /,\s*as\s+in\s+([\p{L}\p{M}][\p{L}\p{M}'’-]{3,})\b([^.!?\n]*)/giu
  let delayedMatch: RegExpExecArray | null
  while ((delayedMatch = delayed.exec(text))) {
    const reference = delayedMatch[1]!
    const prefix = text.slice(0, delayedMatch.index)
    const boundary = Math.max(prefix.lastIndexOf('.'), prefix.lastIndexOf('!'), prefix.lastIndexOf('?'), prefix.lastIndexOf(';'), prefix.lastIndexOf('\n'), prefix.lastIndexOf(',')) + 1
    const words = [...prefix.slice(boundary).matchAll(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu)]
    const targets = words.filter((word) => word[0].toLocaleLowerCase() === reference.toLocaleLowerCase())
    if (targets.length !== 1 || targets[0]!.index! + targets[0]![0].length === prefix.length) continue
    const suffix = delayedMatch[2]!
    const continuation = suffix.search(/,\s+|\s+(?:and|but|so|then)\s+(?=(?:the|a|an|my|your|his|her|our|their|I|we|you|he|she|it|they)\b)/iu)
    const end = continuation < 0 ? delayedMatch.index + delayedMatch[0].length : delayedMatch.index + delayedMatch[0].length - suffix.length + continuation
    text = `${text.slice(0, delayedMatch.index)}${text.slice(end)}`
    changed = true
    delayed.lastIndex = delayedMatch.index
  }
  return { text, changed }
}

function restoreHighConfidenceSentenceBoundaries(input: string): { text: string; count: number } {
  let count = 0
  const text = input.replace(
    /(^|[.!?\u2026][\u201d\u2019"']?(?:[ \t]+)|[\u201c\u2018"'([{][ \t]*)(My God)([ \t]+)(?=[\p{Lu}][\p{Ll}\p{M}'\u2019-]*\b)/gu,
    (_whole, boundary: string, interjection: string, spacing: string) => {
      count += 1
      return `${boundary}${interjection}.${spacing}`
    },
  )
  return { text, count }
}

function capitalizeMessageOpenings(
  input: string,
  protectedTerms: readonly string[],
  capitalizeInitialOpening: boolean,
): string {
  const protectedWords = new Set(
    protectedTerms.flatMap((term) => {
      const firstWord = term.match(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/u)?.[0]
      return firstWord ? [firstWord.toLocaleLowerCase()] : []
    }),
  )
  return input.replace(
    /(^|\n{2,})([ \t]*)([\p{Ll}][\p{L}\p{M}'’-]*)/gu,
    (whole, boundary: string, spacing: string, word: string) => {
      if (!boundary && !capitalizeInitialOpening) return whole
      if (protectedWords.has(word.toLocaleLowerCase()) || /\p{Lu}/u.test(word.slice(1)))
        return whole
      return `${boundary}${spacing}${word.charAt(0).toLocaleUpperCase()}${word.slice(1)}`
    },
  )
}

export function recoverHighConfidenceContextualCommands(input: string): ContextualCommandRecovery {
  const reasons: string[] = []
  const text = input.replace(
    /\bnew pair of graphs?\b[.,;:!?]?/giu,
    (match: string, offset: number, source: string) => {
      const before = source.slice(0, offset)
      const after = source.slice(offset + match.length)
      const followsSentenceBoundary = !before.trim() || /[.!?][\s”’"']*$/u.test(before)
      const precedesSentenceText = /^\s*[“‘"'(]*\p{Lu}/u.test(after)
      const hasLiteralDeterminer =
        /\b(?:a|an|the|this|that|these|those|my|your|our|its|another|each|every)\s+$/iu.test(before)
      if (!followsSentenceBoundary || !precedesSentenceText || hasLiteralDeterminer) return match
      reasons.push('contextual recovery: new paragraph')
      return '\n\n'
    },
  )
  return { text: cleanupPunctuationSpacing(text), reasons }
}

function removeRedundantProviderTerminalMarks(input: string): string {
  return input.replace(/([.?!…][”’"']?)\s+\.(?=\s|[”’"']|$)/gu, '$1')
}

/** An em dash between words always has a space on each side, within its line. */
function spaceEmDashes(input: string): string {
  return input.replace(/([^\s—])[ \t]*—[ \t]*(?=[^\s—])/gu, '$1 — ')
}

/** A dash already rendered by the provider keeps its mark when the spoken “dash” follows it. */
function removeRedundantProviderDashes(input: string): string {
  return input.replace(/—\s*(?:em\s+)?dash\b[.,]?/giu, '—').replace(/—\s*—/gu, '—')
}

function removeRedundantTerminalPunctuationCommands(input: string): string {
  return input
    .replace(/([.?!…][”’"']?)\s+(?:period|full stop)\b[.,]?/giu, '$1')
    .replace(/(\?[”’"']?)\s+question mark\b[.,]?/giu, '$1')
    .replace(/(![”’"']?)\s+exclamation (?:mark|point)\b[.,]?/giu, '$1')
    .replace(
      /(![”’"']?)\s+exclamation\b[.,]?(?=\s*(?:end(?:ing|s)?\s+speech|end\s+single|[”’"']|$))/giu,
      '$1',
    )
    .replace(/(…[”’"']?)\s+(?:ellipsis|dot dot dot|three dots)\b[.,]?/giu, '$1')
}

function replaceExplicitPunctuationCommands(input: string): {
  text: string
  marks: string[]
  reasons: string[]
} {
  const marks: string[] = []
  const reasons: string[] = []
  const pattern = new RegExp(
    `\\b(?:insert|punctuation|command)\\s+(${SPOKEN_PUNCTUATION_TERM_SOURCE})\\b`,
    'gi',
  )
  const text = input.replace(
    new RegExp(`${pattern.source}([.,;:!?…—–-]*)`, pattern.flags),
    (_whole: string, phrase: string, attachedPunctuation: string, offset: number) => {
      const command = punctuationCommand(phrase)
      if (!command) return phrase
      marks.push(command.mark)
      reasons.push(command.reason)
      const normalizedPhrase = singularizeEnclosureCommand(
        phrase.toLocaleLowerCase().replace(/^semi[ -]?colon$/, 'semicolon'),
      )
      const closingReason =
        /^(?:close (?:parenthesis|paren|bracket|quote|quotation|single quote|single quotation|quotation mark|double quotation mark|single quotation mark|brace|curly brace|curly bracket|angle bracket)|quote|quotation|single quote|single quotation|single quotation mark|close quotation mark|close double quotation mark|close single quotation mark|close brace|close curly brace|close curly bracket|close angle bracket|end angle bracket|end brace|end curly brace|end curly bracket|end bracket)$/u.test(
          normalizedPhrase,
        )
          ? command.reason
          : ''
      return `${command.mark}${punctuationAfterSpokenCommand(
        input,
        offset,
        closingReason,
        attachedPunctuation,
      )}`
    },
  )
  return { text, marks, reasons }
}

function singularizeEnclosureCommand(phrase: string): string {
  return phrase
    .replace(/^open parentheses$/, 'open parenthesis')
    .replace(/^close parentheses$/, 'close parenthesis')
    .replace(/^open parens$/, 'open paren')
    .replace(/^close parens$/, 'close paren')
    .replace(/^(open|close|begin|end) brackets$/, '$1 bracket')
    .replace(/^(open|close|begin|end) angle brackets$/, '$1 angle bracket')
    .replace(/^(open|close) square brackets?$/, '$1 bracket')
    .replace(/^(open|close) round brackets?$/, '$1 parenthesis')
    .replace(/^(open|close) braces$/, '$1 brace')
    .replace(/^(open|close) curly braces$/, '$1 curly brace')
    .replace(/^(open|close) curly brackets$/, '$1 curly bracket')
    .replace(/^(open|close) quotation marks$/, '$1 quotation mark')
    .replace(/^(open|close) double quotation marks$/, '$1 double quotation mark')
    .replace(/^(open|close) single quotation marks$/, '$1 single quotation mark')
    .replace(/^(open|close) single quotations?$/, '$1 single quotation')
    .replace(/^open quotations$/, 'open quotation')
    .replace(/^close quotations$/, 'close quotation')
    .replace(/^(open|close) single quotes$/, '$1 single quote')
    .replace(/^open quotes$/, 'open quote')
    .replace(/^close quotes$/, 'close quote')
}

function punctuationCommand(phrase: string): { mark: string; reason: string } | null {
  const normalized = singularizeEnclosureCommand(
    phrase.toLocaleLowerCase().replace(/^semi[ -]?colon$/, 'semicolon'),
  )
  if (normalized === 'new paragraph') return { mark: '\n\n', reason: 'new paragraph' }
  if (normalized === 'new line') return { mark: '\n', reason: 'new line' }
  if (normalized === 'open parenthesis' || normalized === 'open paren')
    return { mark: '(', reason: 'open parenthesis' }
  if (normalized === 'close parenthesis' || normalized === 'close paren')
    return { mark: ')', reason: 'close parenthesis' }
  if (normalized === 'open bracket') return { mark: '[', reason: 'open bracket' }
  if (normalized === 'close bracket') return { mark: ']', reason: 'close bracket' }
  if (normalized === 'begin bracket') return { mark: '<', reason: 'begin bracket' }
  if (normalized === 'end bracket') return { mark: '>', reason: 'end bracket' }
  if (normalized === 'open angle bracket' || normalized === 'begin angle bracket') return { mark: '<', reason: 'open angle bracket' }
  if (normalized === 'close angle bracket' || normalized === 'end angle bracket') return { mark: '>', reason: 'close angle bracket' }
  if (normalized === 'open brace' || normalized === 'open curly brace' || normalized === 'open curly bracket') return { mark: '{', reason: 'open brace' }
  if (normalized === 'close brace' || normalized === 'close curly brace' || normalized === 'close curly bracket') return { mark: '}', reason: 'close brace' }
  if (normalized === 'open quotation mark' || normalized === 'open double quotation mark') return { mark: '“', reason: 'quote' }
  if (normalized === 'close quotation mark' || normalized === 'close double quotation mark') return { mark: '”', reason: 'quote' }
  if (normalized === 'open single quotation mark') return { mark: '‘', reason: 'single quote' }
  if (normalized === 'close single quotation mark') return { mark: '’', reason: 'single quote' }
  if (normalized === 'question mark') return { mark: '?', reason: 'question mark' }
  if (
    normalized === 'exclamation' ||
    normalized === 'exclamation mark' ||
    normalized === 'exclamation point'
  )
    return { mark: '!', reason: 'exclamation mark' }
  if (normalized === 'semicolon') return { mark: ';', reason: 'semicolon' }
  if (normalized === 'colon') return { mark: ':', reason: 'colon' }
  if (normalized === 'comma') return { mark: ',', reason: 'comma' }
  if (normalized === 'full stop' || normalized === 'period') return { mark: '.', reason: 'period' }
  if (normalized === 'ellipsis' || normalized === 'dot dot dot' || normalized === 'three dots')
    return { mark: '…', reason: 'ellipsis' }
  if (normalized === 'em dash' || normalized === 'dash') return { mark: '—', reason: 'em dash' }
  if (normalized === 'en dash') return { mark: '–', reason: 'en dash' }
  if (normalized === 'hyphen') return { mark: '-', reason: 'hyphen' }
  if (normalized === 'apostrophe') return { mark: '’', reason: 'apostrophe' }
  if (normalized === 'asterisk') return { mark: '*', reason: 'asterisk' }
  if (normalized === 'open quote') return { mark: '“', reason: 'quote' }
  if (normalized === 'open quotation') return { mark: '“', reason: 'quote' }
  if (
    normalized === 'close quote' ||
    normalized === 'close quotation' ||
    normalized === 'quote' ||
    normalized === 'quotation'
  )
    return { mark: '”', reason: 'quote' }
  if (normalized === 'open single quote' || normalized === 'open single quotation')
    return { mark: '‘', reason: 'single quote' }
  if (
    normalized === 'close single quote' ||
    normalized === 'close single quotation' ||
    normalized === 'single quote' ||
    normalized === 'single quotation'
  )
    return { mark: '’', reason: 'single quote' }
  return null
}

function replaceSpokenQuotationCommands(
  input: string,
  hasLiteralQuoteContext: boolean,
): {
  text: string
  marks: string[]
  reasons: string[]
} {
  const marks: string[] = []
  const reasons: string[] = []
  const generatedOpeningMarker = '\uE002'
  // The provider often renders the very marks the speaker asked for and leaves
  // the spoken command beside them. Normalize so each command contributes one
  // mark instead of duplicating the rendered one.
  let text = normalizeProviderMarksBesideCommands(input)

  const replaceGuardedAliasPair = (
    beginPhrase: string,
    endPhrase: string,
    opening: string,
    closing: string,
    reason: 'quote' | 'single quote',
  ) => {
    if (hasLiteralQuoteContext) return
    const recoveredClosing = recoverMistranscribedClosingAlias(text, beginPhrase, endPhrase)
    if (recoveredClosing !== null) {
      text = recoveredClosing
      reasons.push('fuzzy spoken command recovery')
    }
    const beginPattern = new RegExp(`\\b${beginPhrase}\\b([.,;:!?…—–-]*)`, 'giu')
    // A comma dictated before the closing command is speech-to-text pause
    // punctuation, not part of the quoted words: "Begin speech, abcd, end
    // speech" must close at "abcd". The leading group also keeps the command's
    // own trailing punctuation available for the inside/outside decision.
    const endPattern = new RegExp(`(,?[ \\t]*)\\b${endPhrase}\\b([.,;:!?…—–-]*)`, 'giu')
    const tokenPattern = new RegExp(`\\b(${beginPhrase}|${endPhrase})\\b`, 'giu')
    const tokens = [...text.matchAll(tokenPattern)]
    if (!tokens.length || tokens.length % 2 !== 0) return
    if (
      tokens.some((token, index) => {
        const phrase = index % 2 === 0 ? beginPhrase : endPhrase
        return !new RegExp(`^${phrase}$`, 'iu').test(token[1] ?? '')
      })
    )
      return
    if (hasNaturalAliasUsage(text)) return
    for (let index = 0; index < tokens.length; index += 2) {
      const contentStart = (tokens[index]!.index ?? 0) + tokens[index]![0].length
      const contentEnd = tokens[index + 1]!.index ?? contentStart
      if (!/[\p{L}\p{N}]/u.test(text.slice(contentStart, contentEnd))) return
    }
    text = text.replace(beginPattern, () => {
      marks.push(opening)
      reasons.push(reason)
      return `${generatedOpeningMarker}${opening}`
    })
    text = text.replace(
      endPattern,
      (whole: string, pause: string, attachedPunctuation: string, offset: number) => {
        marks.push(closing)
        reasons.push(reason)
        const followedByText = text.slice(offset + whole.length).trim().length > 0
        return `${punctuationAfterSpokenCommand(text, offset, reason, attachedPunctuation, followedByText, pause)}${closing}`
      },
    )
  }

  replaceGuardedAliasPair(
    '(?:begin(?:ning|s)?(?:\\s+the)?|again)\\s+speech',
    'end(?:ing|s)? speech',
    '“',
    '”',
    'quote',
  )
  replaceGuardedAliasPair('begin single', 'end single', '‘', '’', 'single quote')

  const replaceFixedOpening = (pattern: RegExp, mark: string, reason: string) => {
    text = text.replace(pattern, () => {
      marks.push(mark)
      reasons.push(reason)
      return `${generatedOpeningMarker}${mark}`
    })
  }
  const replaceFixedClosing = (pattern: RegExp, mark: string, reason: string) => {
    text = text.replace(
      pattern,
      (whole: string, pause: string, attachedPunctuation: string, offset: number) => {
        marks.push(mark)
        reasons.push(reason)
        const followedByText = text.slice(offset + whole.length).trim().length > 0
        return `${punctuationAfterSpokenCommand(text, offset, reason, attachedPunctuation, followedByText, pause)}${mark}`
      },
    )
  }
  replaceFixedOpening(/\bopen single quotation marks?\b([.,;:!?…—–-]*)/gi, '‘', 'single quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose single quotation marks?\b([.,;:!?…—–-]*)/gi, '’', 'single quote')
  replaceFixedOpening(/\bopen single quotations?\b([.,;:!?…—–-]*)/gi, '‘', 'single quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose single quotations?\b([.,;:!?…—–-]*)/gi, '’', 'single quote')
  replaceFixedOpening(/\bopen single quotes?\b([.,;:!?…—–-]*)/gi, '‘', 'single quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose single quotes?\b([.,;:!?…—–-]*)/gi, '’', 'single quote')
  replaceFixedOpening(/\bopen double quotation marks?\b([.,;:!?…—–-]*)/gi, '“', 'quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose double quotation marks?\b([.,;:!?…—–-]*)/gi, '”', 'quote')
  replaceFixedOpening(/\bopen quotation marks?\b([.,;:!?…—–-]*)/gi, '“', 'quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose quotation marks?\b([.,;:!?…—–-]*)/gi, '”', 'quote')
  replaceFixedOpening(/\bopen quotations?\b([.,;:!?…—–-]*)/gi, '“', 'quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose quotations?\b([.,;:!?…—–-]*)/gi, '”', 'quote')
  replaceFixedOpening(/\bopen quotes?\b([.,;:!?…—–-]*)/gi, '“', 'quote')
  replaceFixedClosing(/(,?[ \t]*)\bclose quotes?\b([.,;:!?…—–-]*)/gi, '”', 'quote')

  const replacePaired = (
    pattern: RegExp,
    opening: string,
    closing: string,
    reason: 'quote' | 'single quote',
  ) => {
    if (hasLiteralQuoteContext) return
    const count = text.match(pattern)?.length ?? 0
    if (count < 2 || count % 2 !== 0) return
    text = stripProviderRenderedQuotesBesidePairedCommands(text, reason)
    let occurrence = 0
    text = text.replace(
      pattern,
      (whole: string, pause: string, attachedPunctuation: string, offset: number) => {
        const isOpening = occurrence % 2 === 0
        const mark = isOpening ? opening : closing
        occurrence += 1
        marks.push(mark)
        reasons.push(reason)
        if (isOpening) return `${pause}${generatedOpeningMarker}${mark}`
        const followedByText = text.slice(offset + whole.length).trim().length > 0
        return `${punctuationAfterSpokenCommand(text, offset, reason, attachedPunctuation, followedByText, pause)}${mark}`
      },
    )
  }
  replacePaired(/(,?[ \t]*)\bsingle (?:quotation\s+marks?|quotations?|quotes?)\b([.,;:!?…—–-]*)/gi, '‘', '’', 'single quote')
  replacePaired(/(,?[ \t]*)\b(?<!single\s)(?:double\s+)?(?:quotation\s+marks?|quotations?|quotes?)\b([.,;:!?…—–-]*)/gi, '“', '”', 'quote')

  text = formatGeneratedQuotationOpenings(text, generatedOpeningMarker)
  // Any remaining doubled marks collapse so a quotation is opened and closed
  // exactly once.
  text = collapseDuplicateEnclosureMarks(text)

  return { text, marks, reasons }
}

/**
 * Collapse a doubled enclosure so it opens and closes exactly once. Only a
 * directly duplicated opening or closing mark is merged, so nested enclosures
 * ("(“x”)") keep their inner pair.
 */
function collapseDuplicateEnclosureMarks(input: string): string {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['“', '”'],
    ['‘', '’'],
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['<', '>'],
  ]
  let text = input
  for (const [opening, closing] of pairs) {
    text = text
      .replace(new RegExp(`${escapeRegExp(opening)}{2,}`, 'gu'), opening)
      .replace(new RegExp(`${escapeRegExp(closing)}{2,}`, 'gu'), closing)
  }
  // A doubled straight/curly quote is still a duplicate of the same family.
  text = text.replace(/“+/gu, '“').replace(/”+/gu, '”').replace(/‘+/gu, '‘').replace(/’+/gu, '’')
  return text
}

/**
 * Remove enclosure marks or commands that a provider rendered beside a spoken
 * enclosure command, so the command supplies the only opening and closing mark.
 *
 * Handles the three shapes a provider produces:
 *  - the pair is already rendered and both commands remain:
 *    "Open quote “hello” close quote" → "“hello”"
 *  - only one side is rendered and its command remains:
 *    "“Open quote hello" → "“hello", "hello close quote”" → "hello”"
 *  - commands wrap an already-rendered pair, possibly with a comma after the
 *    opening command: "“Open quote, hello, close quote”" → "“hello”"
 *
 * Commands with no rendered mark beside them are left to the existing command
 * replacement, so "Open quote hello" still opens and "Open quote" alone still
 * yields one mark.
 */
function normalizeProviderMarksBesideCommands(input: string): string {
  const baseName =
    '(?:double\\s+|single\\s+|curly\\s+|angle\\s+|square\\s+|round\\s+)?(?:quotation\\s+marks?|quotes?|quotation|speech|single|parenthes[ie]s|parens?|brackets?|braces?)'
  // For quotes the provider may render either the curly or the straight mark,
  // and a straight mark can stand in for both sides of the pair.
  const pairs: ReadonlyArray<{ opening: string; closing: string; name: string }> = [
    { opening: '“', closing: '”', name: baseName },
    { opening: '‘', closing: '’', name: baseName },
    { opening: '(', closing: ')', name: '(?:paren(?:thesis)?s?|parenthes[ie]s|round\\s+brackets?)' },
    { opening: '[', closing: ']', name: '(?:square\\s+)?brackets?' },
    { opening: '{', closing: '}', name: '(?:braces?|curly\\s+(?:braces?|brackets?))' },
    { opening: '<', closing: '>', name: '(?:(?:angle|lower)\\s+)?(?:angle\\s+)?brackets?' },
  ]
  let text = input
  // "“Open quote, hello, close quote”": the provider quoted the whole command.
  // The commands stay; the enclosing quotes and the comma after the opening
  // command are dropped so ordinary command handling produces one pair.
  text = text.replace(
    new RegExp(
      `[“"']([ \\t]*)(\\b(?:open|begin(?:ning|s)?|again)\\s+(?:the\\s+)?${baseName}\\b)[ \\t]*([\\s\\S]*?)[ \\t]*(${`\\b(?:close|end(?:ing|s)?|ends)\\s+(?:the\\s+)?${baseName}\\b`})([.,;:!?…—–-]*)[ \\t]*[”"']`,
      'giu',
    ),
    (
      _whole: string,
      _space: string,
      opening: string,
      content: string,
      closing: string,
      trailing: string,
    ) => {
      const opener = opening.replace(/[,;:]+$/u, '').trim()
      const body = content.replace(/^[\s,;:—–-]+/u, '').replace(/[\s,;:—–-]+$/u, '').trim()
      if (!body) return _whole
      return `${opener} ${body} ${closing}${trailing}`
    },
  )
  // A command that the provider already rendered as a quote pair may come from a
  // bare "quote … quote" command. Treat the pair like a spoken command so the
  // remaining handling produces exactly one pair.
  text = text.replace(
    new RegExp(`[“"']([ \\t]*)(\\b(?:quotation\\s+marks?|quotations?|quotes?)\\b)[ \\t]*([\\s\\S]*?)[ \\t]*(\\b(?:quotation\\s+marks?|quotations?|quotes?)\\b)[ \\t]*[”"']`, 'giu'),
    (_whole: string, _space: string, opening: string, content: string, closing: string) => {
      const body = content.replace(/^[\s,;:—–-]+/u, '').replace(/[\s,;:—–-]+$/u, '').trim()
      if (!body) return _whole
      return `${opening} ${body} ${closing}`
    },
  )
  // A lone comma directly after an opening command is paused punctuation, not
  // part of the quoted words: "Open quote, hello" opens at "hello".
  text = text.replace(
    new RegExp(`(\\b(?:open|begin(?:ning|s)?|again)\\s+(?:the\\s+)?${baseName}\\b)[,;:]+[ \\t]*`, 'giu'),
    '$1 ',
  )
  for (const { opening, closing, name } of pairs) {
    const openCommand = `\\b(?:open|begin(?:ning|s)?|again)\\s+(?:the\\s+)?${name}\\b`
    const closeCommand = `\\b(?:close|end(?:ing|s)?|ends)\\s+(?:the\\s+)?${name}\\b`
    const trailing = '([.,;:!?…—–-]*)'
    // A straight quote can be either side of the pair, so accept it wherever the
    // family's own mark appears.
    const openingMark = opening === '“' ? '[“"]' : opening === '‘' ? "[‘']" : escapeRegExp(opening)
    const closingMark = closing === '”' ? '[”"]' : closing === '’' ? "[’']" : escapeRegExp(closing)
    text = text
      // "Open bracket [hello] close bracket." → keep the rendered pair and the
      // sentence punctuation that followed the command.
      .replace(new RegExp(`(?:${openCommand})[.,;:!?…—–-]*[ \\t]*(${openingMark})`, 'giu'), '$1')
      .replace(
        new RegExp(`(${closingMark})[ \\t]*(?:${closeCommand})${trailing}`, 'giu'),
        (_whole: string, mark: string, punctuation: string) => {
          // The closing command's sentence punctuation belongs inside the mark,
          // matching the convention used when the command supplies the mark. A
          // comma is the command's own pause punctuation and is dropped, just as
          // it is when the command supplies the closing mark.
          const terminal = punctuation.replace(/[^.!?…]/gu, '')
          return terminal ? `${terminal}${mark}` : mark
        },
      )
      // "“Open quote hello" and "hello close quote”".
      .replace(new RegExp(`${openingMark}[ \\t]*(?:${openCommand})[.,;:!?…—–-]*`, 'giu'), opening)
      .replace(new RegExp(`(?:${closeCommand})[ \\t]*${closingMark}`, 'giu'), closing)
  }
  return text
}

function hasNaturalAliasUsage(text: string): boolean {
  return /\b(?:begin(?:ning|s)?|again|end(?:ing|s)?)\s+(?:speech|single)\s+(?:therapy|recognition|synthesis|training|class|course|pathology|development|delay|disorder|exercise|practice|section|segment|act)\b/iu.test(
    text,
  )
}

/**
 * Speech-to-text often hears a closing “end speech” as “and speech” or
 * “in speech”. When the transcript contains exactly one unmatched opening alias
 * and ends on that misheard closing phrase, restore the closing alias so the
 * guarded pair can run. Natural “and speech” / “in speech” prose and natural
 * alias usage stay untouched.
 */
function recoverMistranscribedClosingAlias(
  text: string,
  beginPhrase: string,
  endPhrase: string,
): string | null {
  if (hasNaturalAliasUsage(text)) return null
  const beginCount = text.match(new RegExp(`\\b${beginPhrase}\\b`, 'giu'))?.length ?? 0
  const endCount = text.match(new RegExp(`\\b${endPhrase}\\b`, 'giu'))?.length ?? 0
  if (beginCount !== 1 || endCount !== 0) return null
  const kind = endPhrase.slice(endPhrase.indexOf(' ') + 1)
  const closingAliasPattern = new RegExp(
    `\\b(and|in)(?:\\s+(?:a|the))?\\s+(${kind})\\b([.,;:!?…—–-]*)(?=\\s*(?:(?:period|full stop)\\b\\s*)?$)`,
    'iu',
  )
  if (!closingAliasPattern.test(text)) return null
  return text.replace(
    closingAliasPattern,
    (_match: string, conjunction: string, word: string, punctuation: string) => {
      const replacement =
        conjunction === conjunction.toUpperCase()
          ? 'END'
          : /^\p{Lu}/u.test(conjunction)
            ? 'End'
            : 'end'
      return `${replacement} ${word}${punctuation}`
    },
  )
}

function stripProviderRenderedQuotesBesidePairedCommands(
  input: string,
  reason: 'quote' | 'single quote',
): string {
  const phrase =
    reason === 'quote'
      ? '(?<!single\\s)(?:double\\s+)?(?:quotation\\s+marks?|quotations?|quotes?)'
      : 'single\\s+(?:quotation\\s+marks?|quotations?|quotes?)'
  const quoteClass = reason === 'quote' ? '["“”]' : "['‘’]"
  const pattern = new RegExp(
    `(${quoteClass}[ \\t]*)?(\\b${phrase}\\b[.,;:!?…—–-]*)([ \\t]*${quoteClass})?`,
    'gi',
  )
  let occurrence = 0
  return input.replace(
    pattern,
    (_whole, before: string | undefined, command: string, after: string | undefined) => {
      const isOpening = occurrence % 2 === 0
      occurrence += 1
      // Keep a single space where the rendered mark sat, so dropping the mark
      // does not glue the command to the quoted words.
      return isOpening
        ? `${before ?? ''}${command}${after ? ' ' : ''}`
        : `${before ? ' ' : ''}${command}${after ?? ''}`
    },
  )
}

const CLOSING_ENCLOSURE_REASONS = new Set([
  'close parenthesis',
  'close bracket',
  'end bracket',
  'close angle bracket',
  'end angle bracket',
  'close brace',
  'close curly brace',
  'close curly bracket',
])

function punctuationAfterSpokenCommand(
  source: string,
  commandOffset: number,
  commandReason: string,
  attachedPunctuation: string,
  followedByText = false,
  pausePunctuation = '',
): string {
  const isQuotation = commandReason === 'quote' || commandReason === 'single quote'
  if (!isQuotation && !CLOSING_ENCLOSURE_REASONS.has(commandReason)) return ''
  const contentBeforeCommand = source.slice(0, commandOffset).trimEnd()
  const terminalPunctuation = attachedPunctuation.replace(/[^.?!…]/gu, '')
  const contentAlreadyEndsSentence =
    /[.?!…]$/u.test(contentBeforeCommand) ||
    /\b(?:period|full stop|question mark|exclamation(?: (?:mark|point))?|ellipsis|dot dot dot|three dots)$/iu.test(
      contentBeforeCommand,
    )
  // A comma dictated before the closing command is the pause between the quoted
  // words and the command. It is the dialogue separator only when the command is
  // followed by more words ("… end speech, she said"); otherwise the command ends
  // the sentence and the comma is dropped: "Begin speech, abcd, end speech" →
  // “Abcd”. A comma attached after the closing command is provider punctuation
  // and is never copied inside.
  if (
    isQuotation &&
    /,/u.test(pausePunctuation) &&
    followedByText &&
    !contentAlreadyEndsSentence
  )
    return ','
  if (terminalPunctuation) {
    if (contentAlreadyEndsSentence) return ''
    const quotedContentAlreadyEndsWithPunctuation =
      isQuotation &&
      (/[,;:—–-]$/u.test(contentBeforeCommand) ||
        /\b(?:comma|semicolon|semi[ -]?colon|colon|em dash|en dash|hyphen|dash)$/iu.test(
          contentBeforeCommand,
        ))
    if (quotedContentAlreadyEndsWithPunctuation) return ''
    return terminalPunctuation
  }
  return ''
}

function formatGeneratedQuotationOpenings(input: string, marker: string): string {
  const markedOpening = new RegExp(`${marker}([“‘])[ \\t]*([\\p{Ll}][\\p{L}\\p{M}'’-]*)`, 'gu')

  return input
    .replace(markedOpening, (_whole: string, quote: string, word: string) => {
      const hasInternalUppercase = /\p{Lu}/u.test(word.slice(1))
      const formattedWord = hasInternalUppercase
        ? word
        : `${word.charAt(0).toLocaleUpperCase()}${word.slice(1)}`
      return `${quote}${formattedWord}`
    })
    .replaceAll(marker, '')
}

function replaceExplicitSpelling(
  input: string,
  compactUppercaseSpelling = false,
): Pick<DeterministicNormalization, 'text' | 'learningCandidates' | 'ambiguities'> {
  const learningCandidates: SpellingLearningCandidate[] = []
  const ambiguities: string[] = []
  const separatedPattern =
    /\b(?:(all caps|uppercase|lowercase|capitalized?)\s+)?((?:(?:[A-Za-z]\s*(?:-|dash|[.,](?:\s+dash)?|['\u2019])\s*){2,}[A-Za-z](?![A-Za-z]))|(?:(?:[A-Za-z]\s+){2,}[A-Za-z](?![A-Za-z])))(?:\s*([,;:]?)\s+([A-Za-z][A-Za-z'-]*))?/gi
  let text = input.replace(
    separatedPattern,
    (
      whole,
      casing: string | undefined,
      spoken: string,
      separator: string | undefined,
      cue: string | undefined,
    ) => {
      const letters = extractLetters(spoken)
      if (letters.length < 3) return whole
      const matchingCue = cueMatchesLetters(cue, letters) ? cue : undefined
      const canonical =
        matchingCue && !casing ? matchingCue : applySpellingCasing(matchingCue ?? letters, casing)
      learningCandidates.push({ canonical, spokenVariant: spoken.trim() })
      return `${canonical}${unmatchedCueSuffix(separator, cue, matchingCue)}`
    },
  )

  const compactHyphenatedPattern =
    /\b(?:(all caps|uppercase|lowercase|capitalized?)\s+)?((?:[A-Za-z]{2,}-)+[A-Za-z]{2,})(?:\s*([,;:]?)\s+([A-Za-z][A-Za-z'-]*))?/gi
  text = text.replace(
    compactHyphenatedPattern,
    (
      whole,
      casing: string | undefined,
      spoken: string,
      separator: string | undefined,
      cue: string | undefined,
    ) => {
      const letters = extractLetters(spoken)
      const matchingCue = cueMatchesLetters(cue, letters) ? cue : undefined
      if (!/[A-Z]{2,}/.test(spoken) || (!casing && !matchingCue)) return whole
      const canonical =
        matchingCue && !casing ? matchingCue : applySpellingCasing(matchingCue ?? spoken, casing)
      learningCandidates.push({ canonical, spokenVariant: spoken.trim() })
      return `${canonical}${unmatchedCueSuffix(separator, cue, matchingCue)}`
    },
  )

  // Some transcription providers collapse a deliberately spelled sequence into
  // one uppercase token (for example, "S H E A F" becomes "SHEAF"). Ordinary
  // dictation still requires a casing cue; edit payloads can opt into treating
  // compact uppercase tokens as explicit spelling, defaulting them to lowercase.
  const compactUppercasePattern =
    /\b(?:(all caps|uppercase|lowercase|capitalized?)\s+)?([A-Z]{3,})(?![A-Za-z])(?:\s*([,;:]?)\s+([A-Za-z][A-Za-z'-]*))?/g
  text = text.replace(
    compactUppercasePattern,
    (
      whole,
      casing: string | undefined,
      spoken: string,
      separator: string | undefined,
      cue: string | undefined,
    ) => {
      if (!casing && !compactUppercaseSpelling) return whole
      const matchingCue = cueMatchesLetters(cue, spoken) ? cue : undefined
      const canonical = applySpellingCasing(matchingCue ?? spoken, casing)
      learningCandidates.push({ canonical, spokenVariant: spoken.trim() })
      return `${canonical}${unmatchedCueSuffix(separator, cue, matchingCue)}`
    },
  )

  for (const candidate of learningCandidates) {
    text = text.replace(
      new RegExp(`\\b(write|type|spell)\\s*,\\s+(?=${escapeRegExp(candidate.canonical)}\\b)`, 'gi'),
      '$1 ',
    )
  }
  return { text, learningCandidates, ambiguities }
}

function unmatchedCueSuffix(
  separator: string | undefined,
  cue: string | undefined,
  matchingCue: string | undefined,
): string {
  if (!cue || matchingCue) return ''
  return `${separator ?? ''} ${cue}`
}

function extractLetters(value: string): string {
  return (
    value
      .replace(/\bdash\b/gi, '-')
      .match(/[A-Za-z'\u2019]/g)
      ?.join('') ?? ''
  )
}

function normalizeApostrophesInsideExplicitSpelling(value: string): string {
  const spelledBeforeApostrophe =
    /((?:(?:[A-Za-z]\s*(?:-|dash)\s*){2,}|(?:[A-Za-z]\s+){2,})[A-Za-z])\s*(?:-|dash)?\s*apostrophe\s*(?:-|dash)?\s*([A-Za-z])\b/gi
  const spelledAfterApostrophe =
    /\b([A-Za-z])\s*(?:-|dash)?\s*apostrophe\s*(?:-|dash)?\s*((?:[A-Za-z]\s*(?:-|dash)\s*){2,}[A-Za-z])/gi
  return value
    .replace(spelledBeforeApostrophe, '$1\u2019$2')
    .replace(spelledAfterApostrophe, '$1\u2019$2')
}

function cueMatchesLetters(cue: string | undefined, letters: string): cue is string {
  return Boolean(
    cue &&
    cue.replace(/[-'\u2019]/g, '').toLowerCase() ===
      letters.replace(/[-'\u2019]/g, '').toLowerCase(),
  )
}

export function applySpellingCasing(value: string, casing: string | undefined): string {
  if (!casing) return value.toLowerCase()
  const normalized = casing.toLowerCase()
  if (normalized === 'all caps' || normalized === 'uppercase') return value.toUpperCase()
  if (normalized === 'lowercase') return value.toLowerCase()
  return value
    .split(/([-\u2019'])/)
    .map((part) =>
      part === '-' || part === "'" || part === '\u2019'
        ? part
        : `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`,
    )
    .join('')
    .replace(/(['\u2019])S$/u, '$1s')
}

function cleanupPunctuationSpacing(value: string): string {
  return value
    .replace(/[ \t]+([,.;:!?)\]>}])/g, '$1')
    .replace(/([(<[{])\s+/g, '$1')
    .replace(/([“‘])[ \t]+/g, '$1')
    .replace(/[ \t]+([”’])/g, '$1')
    .replace(/[ \t]+…/g, '…')
    .replace(/(?<=\p{L})[ \t]*’[ \t]*(?=\p{L})/gu, '’')
    .replace(/[ \t]*-[ \t]*/g, '-')
    .replace(/[,;:]\s*([.!?])/g, '$1')
    // Protect the standard three-period ellipsis from duplicate-mark cleanup.
    .replace(/(?<!\.)\.{3}(?!\.)/gu, '…')
    .replace(/([,.;:!?])(?:\s*\1)+/g, '$1')
    .replace(/…(?:\s*\.){1,3}/g, '…')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/([,.;:!?])(?=[A-Za-z])/g, '$1 ')
    .replace(/^[ \t]+/, '')
    .replace(/\s+$/, '')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
