// src/domain/id.ts
function createId() {
  const bytes = new Uint8Array(16);
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.getRandomValues === "function") {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = bytes[6] & 15 | 64;
  bytes[8] = bytes[8] & 63 | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// src/domain/draft-session.ts
var MAX_DRAFT_CHARACTERS = 1e5;
var MAX_HISTORY_ENTRIES = 200;
var MAX_RECORDING_SEGMENTS = 200;

// src/domain/request-registry.ts
var RequestRegistry = class {
  constructor(timeoutMs, onTimeout) {
    this.timeoutMs = timeoutMs;
    this.onTimeout = onTimeout;
  }
  pending = /* @__PURE__ */ new Map();
  wait(requestId, timeoutMs = this.timeoutMs) {
    this.cancel(requestId);
    return new Promise((settle) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(requestId)) return;
        this.onTimeout?.(requestId);
        settle({ status: "timed-out" });
      }, timeoutMs);
      this.pending.set(requestId, { timer, settle });
    });
  }
  resolve(requestId, value) {
    const request = this.pending.get(requestId);
    if (!request) return false;
    this.pending.delete(requestId);
    clearTimeout(request.timer);
    request.settle({ status: "resolved", value });
    return true;
  }
  cancel(requestId) {
    const request = this.pending.get(requestId);
    if (!request) return false;
    this.pending.delete(requestId);
    clearTimeout(request.timer);
    request.settle({ status: "cancelled" });
    return true;
  }
  cancelAll() {
    for (const requestId of [...this.pending.keys()]) this.cancel(requestId);
  }
  get size() {
    return this.pending.size;
  }
};

// src/protocol/messages.ts
var PROTOCOL_VERSION = 7;
var APP_VERSION = "1.6.30";
var REQUEST_TIMEOUT_MS = 15e3;
var NORMALIZATION_TIMEOUT_MS = 12e4;
var DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS = 120;
var MIN_NORMALIZATION_MODEL_TIMEOUT_SECONDS = 5;
var MAX_NORMALIZATION_MODEL_TIMEOUT_SECONDS = 180;
var SEND_TIMEOUT_MS = 12e4;
var PHASE_FOUR_PERMISSIONS = [
  "media",
  "chats",
  "chat_mutation",
  "generation",
  "characters"
];
function createRequestId(prefix = "request") {
  return `${prefix}-${Date.now().toString(36)}-${createId()}`;
}

// src/domain/wrapper-families.ts
var WRAPPER_FAMILIES = [
  {
    id: "double-quote",
    open: "\u201C",
    close: "\u201D",
    name: "quotation marks",
    explanatoryName: "quotation marks",
    tokenPattern: String.raw`(?:(?:double\s+)?(?:quotation\s+marks?|quote\s+marks?|quotations?|quotes?|double\s+quotes?))`,
    openPattern: /^[“"]$/u,
    closePattern: /^[”"]$/u
  },
  {
    id: "single-quote",
    open: "\u2018",
    close: "\u2019",
    name: "single quotation marks",
    explanatoryName: "single quotation marks",
    tokenPattern: String.raw`(?:(?:single\s+)?(?:single\s+(?:quotation|quote|quotations|quotes|mark)(?:\s+marks?)?|singles?|single))`,
    openPattern: /^[‘']$/u,
    closePattern: /^[’']$/u
  },
  {
    id: "parentheses",
    open: "(",
    close: ")",
    name: "parentheses",
    explanatoryName: "parentheses",
    tokenPattern: String.raw`(?:parens?|parentheses|parenthesis|round\s+brackets?|round\s+bracket)`,
    openPattern: /^\($/u,
    closePattern: /^\)$/u
  },
  {
    id: "brackets",
    open: "[",
    close: "]",
    name: "brackets",
    explanatoryName: "brackets",
    tokenPattern: String.raw`(?:square\s+brackets?|square\s+bracket|brackets?|bracket)`,
    openPattern: /^\[$/u,
    closePattern: /^\]$/u
  },
  {
    id: "braces",
    open: "{",
    close: "}",
    name: "braces",
    explanatoryName: "braces",
    tokenPattern: String.raw`(?:curly\s+(?:braces?|brackets?)|curly\s+ones?|braces?|brace|curly\s+bracket)`,
    openPattern: /^\{$/u,
    closePattern: /^\}$/u
  },
  {
    id: "angle-brackets",
    open: "<",
    close: ">",
    name: "angle brackets",
    explanatoryName: "angle brackets",
    tokenPattern: String.raw`(?:angle\s+brackets?|angle\s+bracket|less\s+than\s+greater\s+than|greater\s+than\s+less\s+than|greater\s+and\s+less\s+than|less\s+and\s+greater\s+than|greater\s+less\s+than|less\s+greater\s+than|less\s+than\s+(?:and\s+)?more\s+than|chevrons?|chevron)`,
    openPattern: /^<$/u,
    closePattern: /^>$/u
  }
];
var OPEN_TO_FAMILY = new Map(WRAPPER_FAMILIES.map((family) => [family.open, family]));
var CLOSE_TO_FAMILY = new Map(WRAPPER_FAMILIES.map((family) => [family.close, family]));
var OPENERS_GROUP = `(?:${WRAPPER_FAMILIES.map((family) => [family.open]).flat().map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")}|"|')`;
var CLOSERS_GROUP = `(?:${WRAPPER_FAMILIES.map((family) => [family.close]).flat().map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")}|"|')`;
var CLOSERS_LITERALS = [
  ...WRAPPER_FAMILIES.map((family) => family.close),
  ",",
  ";",
  ":",
  "!",
  "?",
  ".",
  ")",
  "}",
  "]",
  '"',
  `'`
];
var PUNCTUATION_CLOSERS_REGEX = new RegExp(
  `[${CLOSERS_LITERALS.map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}]`,
  "u"
);
var WRAPPER_OPENERS_REGEX = new RegExp(OPENERS_GROUP, "u");
var WRAPPER_CLOSERS_REGEX = new RegExp(CLOSERS_GROUP, "u");
var WRAPPER_TOKEN_PATTERN = WRAPPER_FAMILIES.map((family) => family.tokenPattern).join("|");

// src/domain/edit-pipeline.ts
var EDIT_SCHEMA_VERSION = 2;
var MAX_EDIT_OPERATIONS = 8;
var MAX_EDIT_TEXT_LENGTH = 1e4;
function parseEditPlan(value) {
  if (!isRecord(value) || value.schemaVersion !== EDIT_SCHEMA_VERSION) return null;
  const allowedPlanKeys = /* @__PURE__ */ new Set(["schemaVersion", "draftVersion", "operations", "explanation"]);
  if (Object.keys(value).some((key) => !allowedPlanKeys.has(key))) return null;
  if (!isNonNegativeInteger(value.draftVersion)) return null;
  if (!Array.isArray(value.operations) || value.operations.length < 1) return null;
  if (value.operations.length > MAX_EDIT_OPERATIONS) return null;
  if (typeof value.explanation !== "string" || value.explanation.length > 1e3) return null;
  const operations = value.operations.map(parseOperation);
  if (operations.some((operation) => operation === null)) return null;
  if (new Set(operations.map((operation) => operation.id)).size !== operations.length) return null;
  return {
    schemaVersion: EDIT_SCHEMA_VERSION,
    draftVersion: value.draftVersion,
    operations,
    explanation: value.explanation
  };
}
function parseOperation(value) {
  if (!isRecord(value) || !isIdentifier(value.id) || !isRecord(value.target)) return null;
  const allowedOperationKeys = /* @__PURE__ */ new Set([
    "id",
    "type",
    "target",
    "text",
    "caseMode",
    "destination",
    "includeTrailingPunctuation",
    "direction"
  ]);
  if (Object.keys(value).some((key) => !allowedOperationKeys.has(key))) return null;
  const type = value.type;
  if (type !== "replace" && type !== "insert_before" && type !== "insert_after" && type !== "delete" && type !== "delete_range" && type !== "append" && type !== "prepend" && type !== "case" && type !== "split" && type !== "split_sentence" && type !== "join_next" && type !== "join_sentence" && type !== "move_before" && type !== "move_after" && type !== "continue")
    return null;
  const target = parseTarget(value.target);
  if (!target) return null;
  const text = value.text;
  const caseMode = value.caseMode;
  const includeTrailingPunctuation = value.includeTrailingPunctuation;
  if (includeTrailingPunctuation !== void 0 && includeTrailingPunctuation !== true) return null;
  const destination = value.destination === void 0 ? void 0 : isRecord(value.destination) ? parseTarget(value.destination) : null;
  if (value.destination !== void 0 && !destination) return null;
  if (type === "case") {
    if (caseMode !== "capitalize" && caseMode !== "uppercase" && caseMode !== "lowercase")
      return null;
    if (text !== void 0 || destination !== void 0 || includeTrailingPunctuation !== void 0)
      return null;
  } else if (type === "join_sentence") {
    if (text !== void 0 || caseMode !== void 0) return null;
    if (destination === void 0 || !destination) return null;
    if (!hasInlineSelector(target) || !hasInlineSelector(destination)) return null;
    if (target.scope !== void 0 || destination.scope !== void 0) return null;
    if (includeTrailingPunctuation !== void 0) return null;
  } else if (type === "split_sentence") {
    if (text !== void 0 || caseMode !== void 0) return null;
    if (destination === void 0 || !destination) return null;
    if (!hasInlineSelector(target) || !hasInlineSelector(destination)) return null;
    if (target.scope !== void 0 || destination.scope !== void 0) return null;
    if (includeTrailingPunctuation !== void 0) return null;
    if (value.direction !== "before" && value.direction !== "after") return null;
  } else if (type === "delete" || type === "split" || type === "join_next") {
    if (text !== void 0 || caseMode !== void 0) return null;
    if (destination !== void 0) return null;
    if (includeTrailingPunctuation !== void 0 && (type === "join_next" || includeTrailingPunctuation !== true))
      return null;
    if (type === "join_next" && (target.exactText !== void 0 || target.approximateText !== void 0 || target.sentenceOrdinal !== void 0 || target.sentenceFromEnd !== void 0 || target.scope !== void 0))
      return null;
  } else if (type === "delete_range") {
    if (text !== void 0 || caseMode !== void 0 || !destination || includeTrailingPunctuation !== void 0) return null;
    if (!hasInlineSelector(target) || !hasInlineSelector(destination)) return null;
  } else if (type === "move_before" || type === "move_after") {
    if (text !== void 0 || caseMode !== void 0 || !destination) return null;
    if (target.scope !== void 0 || destination.scope !== void 0) return null;
    const sourceIsText = hasInlineSelector(target);
    const destinationIsText = hasInlineSelector(destination);
    if (sourceIsText !== destinationIsText) return null;
    if (includeTrailingPunctuation !== void 0 && !sourceIsText) return null;
  } else if (typeof text !== "string" || text.length > MAX_EDIT_TEXT_LENGTH || caseMode !== void 0 || destination !== void 0 || includeTrailingPunctuation !== void 0) {
    return null;
  }
  return {
    id: value.id,
    type,
    target,
    ...typeof text === "string" ? { text } : {},
    ...typeof caseMode === "string" ? { caseMode } : {},
    ...destination ? { destination } : {},
    ...includeTrailingPunctuation === true ? { includeTrailingPunctuation: true } : {},
    ...type === "split_sentence" && (value.direction === "before" || value.direction === "after") ? { direction: value.direction } : {}
  };
}
function trimTargetBoundary(text) {
  return text.replace(/^[\s.!?…,;:]+/u, "").trim();
}
function parseTarget(value) {
  const allowed = /* @__PURE__ */ new Set([
    "paragraphId",
    "paragraphOrdinal",
    "exactText",
    "approximateText",
    "scope",
    "punctuation",
    "occurrence",
    "occurrenceFromEnd",
    "sentenceOrdinal",
    "sentenceFromEnd",
    "relativePosition",
    "relativeToText",
    "ignorePunctuationForMatch",
    "absoluteStart",
    "absoluteEnd"
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  const target = {};
  if (value.ignorePunctuationForMatch !== void 0) {
    if (typeof value.ignorePunctuationForMatch !== "boolean") return null;
    target.ignorePunctuationForMatch = value.ignorePunctuationForMatch;
  }
  if (value.absoluteStart !== void 0) {
    if (!isNonNegativeInteger(value.absoluteStart)) return null;
    target.absoluteStart = value.absoluteStart;
  }
  if (value.absoluteEnd !== void 0) {
    if (!isNonNegativeInteger(value.absoluteEnd)) return null;
    target.absoluteEnd = value.absoluteEnd;
  }
  if (target.absoluteStart !== void 0 || target.absoluteEnd !== void 0) {
    if (target.absoluteStart === void 0 || target.absoluteEnd === void 0) return null;
    if (target.absoluteStart >= target.absoluteEnd) return null;
    if (target.paragraphId !== void 0 || target.paragraphOrdinal !== void 0 || target.sentenceOrdinal !== void 0 || target.sentenceFromEnd !== void 0 || target.punctuation !== void 0 || target.relativeToText !== void 0 || target.relativePosition !== void 0 || target.exactText !== void 0 || target.approximateText !== void 0) return null;
  }
  if (value.paragraphId !== void 0) {
    if (!isIdentifier(value.paragraphId)) return null;
    target.paragraphId = value.paragraphId;
  }
  if (value.paragraphOrdinal !== void 0) {
    if (!isPositiveInteger(value.paragraphOrdinal)) return null;
    target.paragraphOrdinal = value.paragraphOrdinal;
  }
  if (value.exactText !== void 0) {
    if (typeof value.exactText !== "string" || value.exactText.length < 1 || value.exactText.length > MAX_EDIT_TEXT_LENGTH)
      return null;
    const exactText = trimTargetBoundary(value.exactText);
    if (!exactText) return null;
    target.exactText = exactText;
  }
  if (value.approximateText !== void 0) {
    if (typeof value.approximateText !== "string" || value.approximateText.length < 1 || value.approximateText.length > MAX_EDIT_TEXT_LENGTH)
      return null;
    target.approximateText = value.approximateText;
  }
  if (target.exactText !== void 0 && target.approximateText !== void 0) return null;
  if (value.scope !== void 0) {
    if (value.scope !== "draft") return null;
    target.scope = "draft";
  }
  if (target.scope === "draft" && (target.paragraphId !== void 0 || target.paragraphOrdinal !== void 0 || target.exactText !== void 0 || target.approximateText !== void 0))
    return null;
  if (value.punctuation !== void 0) {
    if (!isPunctuationTarget(value.punctuation)) return null;
    target.punctuation = value.punctuation;
  }
  if (value.occurrence !== void 0) {
    if (!isPositiveInteger(value.occurrence) || value.occurrence > 1e4) return null;
    target.occurrence = value.occurrence;
  }
  if (value.occurrenceFromEnd !== void 0) {
    if (!isPositiveInteger(value.occurrenceFromEnd) || value.occurrenceFromEnd > 1e4) return null;
    target.occurrenceFromEnd = value.occurrenceFromEnd;
  }
  if (target.occurrence !== void 0 && target.occurrenceFromEnd !== void 0) return null;
  if (value.sentenceOrdinal !== void 0) {
    if (!isPositiveInteger(value.sentenceOrdinal) || value.sentenceOrdinal > 1e4) return null;
    target.sentenceOrdinal = value.sentenceOrdinal;
  }
  if (value.sentenceFromEnd !== void 0) {
    if (!isPositiveInteger(value.sentenceFromEnd) || value.sentenceFromEnd > 1e4) return null;
    target.sentenceFromEnd = value.sentenceFromEnd;
  }
  if (target.sentenceOrdinal !== void 0 && target.sentenceFromEnd !== void 0) return null;
  if (value.relativePosition !== void 0) {
    if (value.relativePosition !== "before" && value.relativePosition !== "after") return null;
    target.relativePosition = value.relativePosition;
  }
  if (value.relativeToText !== void 0) {
    if (typeof value.relativeToText !== "string" || value.relativeToText.length < 1 || value.relativeToText.length > MAX_EDIT_TEXT_LENGTH)
      return null;
    target.relativeToText = value.relativeToText;
  }
  const hasRelativePosition = target.relativePosition !== void 0;
  const hasRelativeText = target.relativeToText !== void 0;
  if (hasRelativePosition !== hasRelativeText) return null;
  if (target.punctuation !== void 0 && (target.exactText !== void 0 || target.approximateText !== void 0 || target.scope !== void 0))
    return null;
  if (target.punctuation === void 0 && (target.occurrenceFromEnd !== void 0 || (hasRelativePosition || hasRelativeText) && target.exactText === void 0))
    return null;
  if (target.punctuation === void 0 && target.occurrence !== void 0 && target.exactText === void 0)
    return null;
  if ((target.sentenceOrdinal !== void 0 || target.sentenceFromEnd !== void 0) && (target.exactText !== void 0 || target.approximateText !== void 0 || target.punctuation !== void 0 || target.scope !== void 0 || target.occurrence !== void 0 || target.occurrenceFromEnd !== void 0 || hasRelativePosition || hasRelativeText))
    return null;
  return Object.keys(target).some((key) => key !== "ignorePunctuationForMatch") ? target : null;
}
function hasInlineSelector(target) {
  return target.exactText !== void 0 || target.approximateText !== void 0 || target.punctuation !== void 0 || target.sentenceOrdinal !== void 0 || target.sentenceFromEnd !== void 0 || target.absoluteStart !== void 0;
}
function isPunctuationTarget(value) {
  return value === "period" || value === "comma" || value === "colon" || value === "semicolon" || value === "question_mark" || value === "exclamation_mark" || value === "ellipsis" || value === "quote" || value === "single_quote" || value === "apostrophe" || value === "hyphen" || value === "en_dash" || value === "em_dash" || value === "open_parenthesis" || value === "close_parenthesis" || value === "open_bracket" || value === "close_bracket";
}
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function isIdentifier(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}
function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isPositiveInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// src/protocol/validation.ts
var ERROR_CODES = [
  "MALFORMED_REQUEST",
  "BACKEND_UNAVAILABLE",
  "REQUEST_CANCELLED",
  "INTERNAL_ERROR",
  "DRAFT_TOO_LARGE",
  "DRAFT_EMPTY",
  "DRAFT_PERSIST_FAILED",
  "TRANSCRIPT_EMPTY",
  "NORMALIZATION_FAILED",
  "NORMALIZATION_EXPIRED",
  "EDIT_INTERPRETATION_FAILED",
  "EDIT_TARGET_UNRESOLVED",
  "EDIT_PROPOSAL_EXPIRED",
  "GLOSSARY_CONFLICT",
  "RECORDING_UNDO_CONFLICT",
  "CHAT_MISMATCH",
  "PERMISSION_DENIED",
  "SEND_FAILED"
];
function isBackendResponse(value) {
  if (!hasEnvelope(value) || typeof value.ok !== "boolean") return false;
  if (value.type === "app.health.response") {
    return value.ok === true && isBoundedString(value.backendVersion, 1, 128) && isBoundedString(value.frontendVersion, 1, 128) && isBoundedString(value.serverTimestamp, 1, 128) && isPermissionSnapshot(value.permissions);
  }
  if (value.type === "app.operation.cancelled") {
    return value.ok === true && isIdentifier2(value.targetRequestId) && typeof value.cancellationAccepted === "boolean";
  }
  if (value.type === "draft.snapshot.response") {
    return value.ok === true && (value.outcome === "loaded" || value.outcome === "applied" || value.outcome === "unchanged" || value.outcome === "stale-version") && (value.operationId === void 0 || isIdentifier2(value.operationId)) && isDraftSnapshot(value.snapshot);
  }
  if (value.type === "draft.send.response") {
    return value.ok === true && isIdentifier2(value.operationId) && value.messageIdPresent === true && typeof value.generationIdPresent === "boolean" && isDraftSnapshot(value.snapshot);
  }
  if (value.type === "transcript.normalization.response") {
    return value.ok === true && (value.outcome === "committed" || value.outcome === "review") && isNormalizationProposal(value.proposal) && (value.snapshot === void 0 || isDraftSnapshot(value.snapshot)) && (value.glossaryLearned === void 0 || Array.isArray(value.glossaryLearned) && value.glossaryLearned.every(isGlossaryEntry));
  }
  if (value.type === "edit.proposal.response") {
    return value.ok === true && (value.outcome === "review" || value.outcome === "committed") && isEditProposal(value.proposal) && (value.snapshot === void 0 || isDraftSnapshot(value.snapshot)) && (value.glossaryLearned === void 0 || Array.isArray(value.glossaryLearned) && value.glossaryLearned.every(isGlossaryEntry));
  }
  if (value.type === "edit.candidates.response") {
    return value.ok === true && value.outcome === "selection-required" && isEditCandidateSet(value.candidateSet);
  }
  if (value.type === "phase4.state.response") {
    return value.ok === true && isPhaseFourSettings(value.settings) && Array.isArray(value.connections) && value.connections.every(isNormalizationConnectionOption) && Array.isArray(value.decisionConnections) && value.decisionConnections.every(isNormalizationConnectionOption) && Array.isArray(value.glossary) && value.glossary.every(isGlossaryEntry) && typeof value.canUndoGlossary === "boolean" && typeof value.decisionModelAvailable === "boolean" && (value.notice === void 0 || isBoundedString(value.notice, 1, 1e3));
  }
  if (value.type === "debug.log.response") {
    return value.ok === true && Array.isArray(value.entries) && value.entries.length <= 2100 && value.entries.every((entry) => typeof entry === "string" && entry.length <= 2e3);
  }
  if (value.type === "app.error") {
    return value.ok === false && typeof value.code === "string" && ERROR_CODES.includes(value.code) && isBoundedString(value.message, 1, 2e3) && typeof value.retryable === "boolean" && (value.diagnosticId === void 0 || isBoundedString(value.diagnosticId, 1, 100)) && (value.operationId === void 0 || isIdentifier2(value.operationId)) && (value.snapshot === void 0 || isDraftSnapshot(value.snapshot));
  }
  return false;
}
function sanitizeGrantedPermissions(granted) {
  return {
    declared: [...PHASE_FOUR_PERMISSIONS],
    granted: PHASE_FOUR_PERMISSIONS.filter((permission) => granted.includes(permission))
  };
}
function isDraftSnapshot(value) {
  if (!isRecord2(value)) return false;
  return isIdentifier2(value.chatId) && isNonNegativeInteger2(value.draftVersion) && typeof value.cleanText === "string" && value.cleanText.length <= MAX_DRAFT_CHARACTERS && Array.isArray(value.paragraphs) && value.paragraphs.every(
    (paragraph) => isRecord2(paragraph) && isIdentifier2(paragraph.id) && isPositiveInteger2(paragraph.ordinal) && isNonNegativeInteger2(paragraph.lineIndex) && typeof paragraph.text === "string" && paragraph.text.trim().length > 0
  ) && Array.isArray(value.history) && value.history.length <= MAX_HISTORY_ENTRIES && value.history.every(isHistoryEntry) && (value.latestDiff === null || isDiff(value.latestDiff)) && typeof value.canUndo === "boolean" && typeof value.canRedo === "boolean" && Array.isArray(value.recordingSegments) && value.recordingSegments.length <= MAX_RECORDING_SEGMENTS && value.recordingSegments.every(isRecordingSegment) && typeof value.canUndoRecording === "boolean" && typeof value.dirty === "boolean" && isBoundedString(value.updatedAt, 1, 128);
}
function isHistoryEntry(value) {
  return isRecord2(value) && isIdentifier2(value.id) && (value.kind === "manual-edit" || value.kind === "automated-edit" || value.kind === "undo" || value.kind === "redo" || value.kind === "recording-append" || value.kind === "recording-undo") && (value.editGroupId === void 0 || isIdentifier2(value.editGroupId)) && isNonNegativeInteger2(value.beforeVersion) && isPositiveInteger2(value.afterVersion) && isBoundedString(value.timestamp, 1, 128) && isDiff(value.diff);
}
function isRecordingSegment(value) {
  return isRecord2(value) && isIdentifier2(value.id) && isBoundedString(value.rawTranscript, 1, MAX_DRAFT_CHARACTERS) && isBoundedString(value.normalizedTranscript, 1, MAX_DRAFT_CHARACTERS) && isRecordingNormalization(value.normalization) && isBoundedString(value.committedText, 1, MAX_DRAFT_CHARACTERS) && isNonNegativeInteger2(value.startOffset) && isNonNegativeInteger2(value.beforeVersion) && isPositiveInteger2(value.resultingVersion) && value.resultingVersion === value.beforeVersion + 1 && isBoundedString(value.committedAt, 1, 128);
}
function isRecordingNormalization(value) {
  return isRecord2(value) && Array.isArray(value.reasons) && value.reasons.every((reason) => isBoundedString(reason, 1, 200)) && isNonNegativeInteger2(value.contextMessageCount) && isNonNegativeInteger2(value.contextCharacterCount) && typeof value.contextTruncated === "boolean" && typeof value.contextualModelUsed === "boolean";
}
function isDiff(value) {
  return isRecord2(value) && typeof value.removed === "string" && typeof value.added === "string" && value.removed.length <= MAX_DRAFT_CHARACTERS && value.added.length <= MAX_DRAFT_CHARACTERS && isNonNegativeInteger2(value.startOffset) && Array.isArray(value.affectedParagraphOrdinals) && value.affectedParagraphOrdinals.every(isPositiveInteger2);
}
function isPermissionSnapshot(value) {
  if (!isRecord2(value) || !Array.isArray(value.declared) || !Array.isArray(value.granted)) {
    return false;
  }
  return value.declared.length === PHASE_FOUR_PERMISSIONS.length && value.declared.every((permission, index) => permission === PHASE_FOUR_PERMISSIONS[index]) && value.granted.length <= PHASE_FOUR_PERMISSIONS.length && value.granted.every((permission) => PHASE_FOUR_PERMISSIONS.includes(permission)) && new Set(value.granted).size === value.granted.length;
}
function isPhaseFourSettings(value) {
  return isRecord2(value) && isNonNegativeInteger2(value.contextMessageCount) && value.contextMessageCount <= 20 && (value.referenceCacheLimit === void 0 || isNonNegativeInteger2(value.referenceCacheLimit) && value.referenceCacheLimit <= 200) && (value.referenceAdmissionOccurrences === void 0 || isNonNegativeInteger2(value.referenceAdmissionOccurrences) && value.referenceAdmissionOccurrences >= 1 && value.referenceAdmissionOccurrences <= 5) && typeof value.contextualNormalizationEnabled === "boolean" && (value.grammarRepairMode === "off" || value.grammarRepairMode === "when_needed" || value.grammarRepairMode === "always") && (value.glossaryDefaultScope === void 0 || value.glossaryDefaultScope === "local" || value.glossaryDefaultScope === "global") && (value.decisionConnectionId === void 0 || value.decisionConnectionId === null || isIdentifier2(value.decisionConnectionId)) && (value.normalizationConnectionId === null || isIdentifier2(value.normalizationConnectionId)) && typeof value.normalizationModelOverride === "string" && value.normalizationModelOverride.length <= 200 && (value.normalizationModelTimeoutSeconds === void 0 || isNonNegativeInteger2(value.normalizationModelTimeoutSeconds) && value.normalizationModelTimeoutSeconds >= 5 && value.normalizationModelTimeoutSeconds <= 180) && (value.debugLoggingEnabled === void 0 || typeof value.debugLoggingEnabled === "boolean");
}
function isNormalizationConnectionOption(value) {
  return isRecord2(value) && isIdentifier2(value.id) && isBoundedString(value.name, 1, 200) && isBoundedString(value.provider, 1, 200) && typeof value.model === "string" && value.model.length <= 200 && typeof value.isDefault === "boolean";
}
function isNormalizationProposal(value) {
  return isRecord2(value) && isIdentifier2(value.operationId) && isIdentifier2(value.chatId) && isNonNegativeInteger2(value.expectedVersion) && isBoundedString(value.rawTranscript, 1, MAX_DRAFT_CHARACTERS) && isBoundedString(value.candidateText, 1, MAX_DRAFT_CHARACTERS) && Array.isArray(value.reasons) && value.reasons.every((reason) => isBoundedString(reason, 1, 200)) && Array.isArray(value.ambiguities) && value.ambiguities.every((reason) => isBoundedString(reason, 1, 500)) && Array.isArray(value.learningCandidates) && value.learningCandidates.every(
    (candidate) => isRecord2(candidate) && isBoundedString(candidate.canonical, 1, 200) && typeof candidate.spokenVariant === "string" && candidate.spokenVariant.length <= 500
  ) && isNonNegativeInteger2(value.contextMessageCount) && isNonNegativeInteger2(value.contextCharacterCount) && typeof value.contextTruncated === "boolean" && typeof value.contextualModelUsed === "boolean";
}
function isEditProposal(value) {
  return isRecord2(value) && (value.failedCommand === void 0 || isRecord2(value.failedCommand) && isPositiveInteger2(value.failedCommand.index) && isIdentifier2(value.failedCommand.operationId) && isBoundedString(value.failedCommand.reason, 1, 1e3)) && isIdentifier2(value.operationId) && isIdentifier2(value.chatId) && isNonNegativeInteger2(value.expectedVersion) && (value.grammarRepairChanges === void 0 || Array.isArray(value.grammarRepairChanges) && value.grammarRepairChanges.every((change) => isBoundedString(change, 1, 500))) && isBoundedString(value.instructionTranscript, 1, MAX_DRAFT_CHARACTERS) && parseEditPlan(value.plan) !== null && Array.isArray(value.operations) && value.operations.length > 0 && value.operations.every(
    (operation) => isRecord2(operation) && isIdentifier2(operation.id) && typeof operation.type === "string" && isNonNegativeInteger2(operation.startOffset) && isNonNegativeInteger2(operation.endOffset) && typeof operation.beforeText === "string" && typeof operation.afterText === "string" && isPositiveInteger2(operation.paragraphOrdinal)
  ) && typeof value.beforeText === "string" && value.beforeText.length <= MAX_DRAFT_CHARACTERS && typeof value.afterText === "string" && value.afterText.length <= MAX_DRAFT_CHARACTERS && Array.isArray(value.affectedParagraphOrdinals) && value.affectedParagraphOrdinals.every(isPositiveInteger2) && typeof value.explanation === "string" && value.explanation.length <= 1e3 && Array.isArray(value.learningCandidates) && value.learningCandidates.every(
    (candidate) => isRecord2(candidate) && isBoundedString(candidate.canonical, 1, 200) && typeof candidate.spokenVariant === "string" && candidate.spokenVariant.length <= 500
  ) && (value.resultingParagraphIds === void 0 || Array.isArray(value.resultingParagraphIds) && value.resultingParagraphIds.length <= MAX_DRAFT_CHARACTERS && value.resultingParagraphIds.every(isIdentifier2) && new Set(value.resultingParagraphIds).size === value.resultingParagraphIds.length);
}
function isEditCandidateSet(value) {
  return isRecord2(value) && isIdentifier2(value.operationId) && isIdentifier2(value.chatId) && isNonNegativeInteger2(value.expectedVersion) && isBoundedString(value.instructionTranscript, 1, MAX_DRAFT_CHARACTERS) && Array.isArray(value.candidates) && value.candidates.length >= 2 && value.candidates.length <= 20 && value.candidates.every(
    (candidate) => isRecord2(candidate) && isIdentifier2(candidate.id) && isIdentifier2(candidate.operationId) && isIdentifier2(candidate.paragraphId) && isPositiveInteger2(candidate.paragraphOrdinal) && isBoundedString(candidate.exactText, 1, MAX_DRAFT_CHARACTERS) && isBoundedString(candidate.preview, 1, MAX_DRAFT_CHARACTERS)
  );
}
function isGlossaryEntry(value) {
  return isRecord2(value) && isIdentifier2(value.id) && isBoundedString(value.canonical, 1, 200) && Array.isArray(value.variants) && value.variants.every((variant) => isBoundedString(variant, 1, 200)) && (value.forbidden === void 0 || Array.isArray(value.forbidden) && value.forbidden.every((word) => isBoundedString(word, 1, 200))) && typeof value.hint === "string" && value.hint.length <= 500 && (value.source === "explicit-spelling" || value.source === "manual") && isNonNegativeInteger2(value.useCount) && isBoundedString(value.createdAt, 1, 128) && isBoundedString(value.updatedAt, 1, 128);
}
function hasEnvelope(value) {
  return isRecord2(value) && value.protocolVersion === PROTOCOL_VERSION && isBoundedString(value.type, 1, 128) && isIdentifier2(value.requestId);
}
function isRecord2(value) {
  return typeof value === "object" && value !== null;
}
function isIdentifier2(value) {
  return isBoundedString(value, 1, 256);
}
function isBoundedString(value, minimum, maximum) {
  return typeof value === "string" && value.length >= minimum && value.length <= maximum;
}
function isNonNegativeInteger2(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isPositiveInteger2(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// src/frontend.ts
var MAX_RECORDING_DURATION_MS = 5 * 60 * 1e3;
var NARROW_COMPOSER_BREAKPOINT_PX = 760;
function getViewportSize() {
  return {
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight
  };
}
function getFloatingWidgetSize() {
  const viewport = getViewportSize();
  if (viewport.width < NARROW_COMPOSER_BREAKPOINT_PX) {
    return {
      width: Math.max(1, Math.min(430, viewport.width - 24)),
      height: Math.max(1, Math.min(714, viewport.height - 24))
    };
  }
  return {
    width: Math.max(1, Math.min(960, viewport.width - 48)),
    height: Math.max(1, Math.min(624, viewport.height - 48))
  };
}
var JARVISTYPE_ICON_SVG = `
  <svg class="jt-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M18 4v10.25A5.75 5.75 0 0 1 12.25 20H10a4 4 0 0 1-4-4"/>
    <path d="M4 9h2.1l1.3-3.25 2.15 6.5 1.7-4.25 1.35 2H18"/>
  </svg>`;
var COMMAND_GROUPS = [
  {
    title: "Dictation",
    examples: [
      ["Record Message", "Record Message, then dictate a new segment."],
      ["Record Edit", "Record Edit, then describe a change to the existing draft."]
    ]
  },
  {
    title: "Punctuation and layout",
    examples: [
      [
        "Spoken punctuation",
        "Say \u201Cperiod,\u201D \u201Ccomma,\u201D \u201Ccolon,\u201D \u201Csemicolon,\u201D \u201Cquestion mark,\u201D \u201Cexclamation mark,\u201D \u201Cellipsis,\u201D \u201Capostrophe,\u201D \u201Casterisk,\u201D \u201Chyphen,\u201D \u201Cdash,\u201D \u201Cen dash,\u201D \u201Cem dash,\u201D \u201Copen parenthesis\u201D or \u201Copen paren,\u201D \u201Cclose parenthesis\u201D or \u201Cclose paren,\u201D \u201Copen bracket,\u201D \u201Cclose bracket,\u201D \u201Cbegin bracket\u201D and \u201Cend bracket\u201D for angle brackets (or \u201Copen angle bracket,\u201D \u201Cclose angle bracket,\u201D \u201Cbegin angle bracket,\u201D and \u201Cend angle bracket\u201D), \u201Copen brace\u201D or \u201Copen curly brace\u201D for \u201C{\u201D, \u201Cclose brace\u201D or \u201Cclose curly brace\u201D for \u201C}\u201D, \u201Copen curly bracket\u201D and \u201Cclose curly bracket\u201D for curly braces, \u201Cnew line,\u201D or \u201Cnew paragraph.\u201D"
      ],
      [
        "Quotations",
        "Say \u201Cquote\u201D or \u201Cquotation\u201D at both ends of a quotation; use \u201Cbegin speech\u201D (or \u201Cagain speech\u201D) and \u201Cend speech,\u201D \u201Cbeginning speech\u201D and \u201Cending speech,\u201D or \u201Cbegins speech\u201D and \u201Cends speech.\u201D For single quotations, say \u201Csingle quote\u201D or \u201Csingle quotation\u201D at both ends, or \u201Cbegin single\u201D and \u201Cend single.\u201D You can also speak any literal marker phrase: \u201Copen quote \u2026 close quote,\u201D \u201Copen quotes \u2026 close quotes,\u201D \u201Copen quotation mark \u2026 close quotation mark,\u201D \u201Copen quotation marks \u2026 close quotation marks,\u201D \u201Copen double quotation mark \u2026 close double quotation mark,\u201D \u201Copen single quote \u2026 close single quote,\u201D \u201Copen single quotes \u2026 close single quotes,\u201D or \u201Copen single quotation mark \u2026 close single quotation mark.\u201D Plural forms of the bracket, parenthesis, brace, and curly-bracket commands work too (\u201Copen brackets \u2026 close brackets,\u201D \u201Copen square brackets \u2026 close square brackets,\u201D \u201Copen parentheses \u2026 close parentheses,\u201D \u201Copen round brackets \u2026 close round brackets,\u201D \u201Copen braces \u2026 close braces,\u201D \u201Copen curly brackets \u2026 close curly brackets,\u201D \u201Copen angle brackets \u2026 close angle brackets\u201D). Singular and plural forms can be mixed in either direction within a family, so \u201Copen quotes \u2026 close quote\u201D and \u201Copen bracket \u2026 close brackets\u201D pair the same way. If speech-to-text mishears \u201Cend speech\u201D as \u201Cand speech\u201D or \u201Cin speech,\u201D it still closes the quotation when a \u201Cbegin speech\u201D alias is open. The closing command\u2019s own sentence punctuation becomes the quotation\u2019s ending punctuation \u2014 \u201Cbegin speech, abcd, end speech?\u201D gives \u201CAbcd?\u201D and \u201Cend speech!?\u201D gives \u201CAbcd!?\u201D \u2014 and a pause comma right before the closing command is dropped unless a dialogue tag follows it (\u201Cend speech, she said\u201D keeps \u201CAbcd,\u201D she said.). Brackets, parentheses, braces, and angle brackets drop the same pause comma and keep the closing command\u2019s punctuation."
      ],
      ["Explicit punctuation", "Say \u201Cinsert period,\u201D \u201Cpunctuation colon,\u201D or \u201Ccommand new line.\u201D"],
      [
        "Literal punctuation word",
        "Say \u201Cthe word period,\u201D \u201Cliteral dash,\u201D \u201Cthe phrase new paragraph,\u201D or \u201Cthe words open parenthesis\u201D to dictate the words themselves."
      ]
    ]
  },
  {
    title: "Replace and insert",
    examples: [
      [
        "Replace",
        "Replace, change, swap, or substitute a target\u2014for example, \u201CChange \u2018pending\u2019 to \u2018approved\u2019 in paragraph 2.\u201D"
      ],
      [
        "Open or close a wrapper pair in place",
        "Say \u201Copen quote the first sentence,\u201D \u201Cclose quote the first sentence,\u201D \u201Copen single quote the last sentence,\u201D \u201Copen bracket the first paragraph,\u201D or \u201Cclose angle bracket the last paragraph\u201D to insert one marker without wrapping: open inserts the opening mark before a sentence or paragraph; close inserts the closing mark after. The same works for every wrapper family \u2014 \u201Copen parenthesis,\u201D \u201Cclose parenthesis,\u201D \u201Copen brace,\u201D \u201Cclose brace,\u201D \u201Copen angle bracket,\u201D \u201Cclose angle bracket,\u201D \u201Copen single quote,\u201D \u201Cclose bracket,\u201D and \u201Copen double quotation mark.\u201D"
      ],
      [
        "Wrap with quote marks or brackets",
        "Say \u201Cput quotation marks around the first paragraph,\u201D \u201Cput single quotes around the first paragraph,\u201D or \u201Cput angle brackets around the second sentence\u201D to wrap a span in a pair of marks. The same range commands also work from point to point: \u201CPut single quotes from Start here to end there.\u201D or \u201CPut angle brackets between X and Y.\u201D Supported pairs are double and single quote marks, parentheses, square and curly brackets, curly braces, and angle brackets; bare forms like \u201CQuote the first paragraph.,\u201D \u201CPut the first paragraph in quotes,\u201D and \u201CAdd single quotes to the first paragraph.\u201D work too."
      ],
      [
        "Insert before",
        "Insert, add, place, or put \u201CUrgent:\u201D before the first sentence."
      ],
      [
        "Insert after",
        "Insert, add, place, or put a new paragraph after paragraph 2 that says \u201CThe route is approved.\u201D"
      ],
      [
        "Quoted insert or replace text",
        'Quote the new text after \u201Cthe sentence\u201D or \u201Cthe phrase\u201D: \u201CInsert after tolerable the sentence \\"My name is Ken.\\"\u201D, \u201CInsert before tolerable the sentence \\"My name is Ken.\\"\u201D, or \u201CReplace tolerable with the phrase \\"my name is Ken.\\"\u201D. The quotation marks delimit the text and are not inserted, and spoken enclosure commands inside them still work \u2014 \u201CReplace tolerable with the sentence \\"begin speech hello there end speech\\"\u201D inserts \u201Chello there\u201D in double quotes, and the same applies to single quotes, parentheses, brackets, braces, and angle brackets.'
      ],
      ["Continue", "Continue the sentence \u201CI look at the man from across the room\u201D with \u201CAnd I decide to wave.\u201D \u2014 the sentence becomes \u201CI look at the man from across the room, and I decide to wave.\u201D The continuation attaches to the end of the matched sentence or fragment: the sentence-ending punctuation is replaced with a comma, the continuation starts with a lowercase first ordinary word (proper nouns and \u201CI\u201D keep their capitalization), and a wrapping pair (quote, paren, bracket, etc) stays around the whole joined text. Spell the sentence/phrase to locate, then the continuation after \u201Cwith\u201D (or \u201Cand\u201D); words like \u201Cfrom,\u201D \u201Cafter,\u201D \u201Cthis phrase,\u201D \u201Cthis sentence,\u201D or \u201Cthis word\u201D are optional fillers. You can also continue from a fragment: \u201CContinue the sentence \u2018his left and turn\u2019 with \u2018And then he begins to shout.\u2019\u201D If X ends with ?, !, \u2026, or combinations like !? or !! or ?! the merged sentence inherits X\u2019s exact terminator instead of Y\u2019s: \u201Chis left and turn?\u201D + continuation \u2192 \u201Chis left and turn, and then he begins to shout?\u201D A leading \u201Cthe phrase,\u201D \u201Cthe sentence,\u201D \u201Cthe word,\u201D \u201Cthis sentence,\u201D etc. in the continuation (with or without attached punctuation) are optional fillers and are dropped: \u201C\u2026with the phrase, only then would you know\u201D attaches just \u201Conly then would you know.\u201D"],
      [
        "Append",
        'Append, add to the end, place at the end, put at the end, or tack onto the end of paragraph 1. The new text can be quoted: \u201CAppend to paragraph 1 the sentence \\"My name is Ken.\\"\u201D.'
      ],
      [
        "Prepend",
        'Prepend, add to the beginning, place at the start, or put at the beginning of paragraph 1. The new text can be quoted too: \u201CPrepend to the first paragraph the phrase \\"my name is Ken.\\"\u201D.'
      ]
    ]
  },
  {
    title: "Delete and move",
    examples: [
      [
        "Delete",
        "Say \u201Cdelete,\u201D \u201Cremove,\u201D \u201Ctake off,\u201D \u201Ctake out,\u201D \u201Cerase,\u201D or \u201Ccut,\u201D followed by the target\u2014for example, \u201CTake off the second sentence in paragraph 1.\u201D"
      ],
      ["Delete a range", "Remove the passage from \u201CI remember the time\u201D to \u201Cnearly in an instant.\u201D Both endpoint phrases and the text between them are removed."],
      ["About a sentence or part", "Say \u201Cdelete the sentence about Erin unwinding,\u201D \u201Creplace the part about Erin unwinding with she rests,\u201D or \u201Cmove the part about Erin unwinding to the end of the paragraph.\u201D Replacing a described sentence or phrase keeps that part\u2019s ending punctuation, so \u201Creplace the phrase about a barista blowing me with I was just with someone\u201D ends the new text with the same period, question mark, or exclamation mark instead of running into the next sentence. You can also move a phrase before or after the sentence about a long war, or to its beginning or end, or \u201Ccontinue the sentence about Erin unwinding with and then she rests.\u201D Join the described sentence with the one next to it: \u201Cjoin the sentence about Erin relaxing with the next\u201D or \u201Cjoin the sentence about Maeve waiting with the previous\u201D \u2014 the literal source accepts the same form: \u201Cjoin the sentence \u2018Maeve waits.\u2019 with the next.\u201D You can also join adjacent inline sentences by description: \u201Cjoin the sentence about Erin relaxing with the sentence about Maeve waiting\u201D \u2014 literal quotations work too, in either operand. Near-threshold matches and overlapping high-confidence spans are flagged for review; unrelated ambiguous matches stop. Quote a literal target containing \u201Cabout\u201D to keep it exact."],
      ["Move", "Move, relocate, or shift \u201Capproved\u201D before \u201Cpending\u201D in paragraph 1."],
      ["Move before", "Move paragraph 3 before paragraph 1."],
      ["Move after", "Move paragraph 1 after paragraph 2."]
    ]
  },
  {
    title: "Paragraphs",
    examples: [
      ["Split", "Split, break, or divide paragraph 1 after \u201CThe launch checklist is ready.\u201D To split a sentence in place: \u201CSplit the sentence \u2018To err is human; to forgive is divine\u2019 before \u2018to forgive.\u2019\u201D Either operand can be a fragment of its sentence: \u201CSplit the sentence \u2018it\u2019s been a long while\u2019 after \u2018Maeve waits\u2019\u201D locates the sentence containing \u2018it\u2019s been a long while\u2019 and splits it at \u2018Maeve waits.\u2019 The split pieces become two independent sentences with sentence-end punctuation; comma or semicolon at the joint become a period (other terminators keep their character); the start of the second part is capitalized; \u201CSplit the sentence about X before/after the word/phrase Y\u201D works the same with description-based targets; if more than one sentence pair matches (or the anchor occurs more than once in the sentence), you\u2019ll be asked to choose."],
      ["Join", "Join, merge, or combine paragraph 1 with the following paragraph. Or the adjacent sentences or fragments: \u201CJoin the sentence \u2018I look at the man from across the room\u2019 with the sentence \u2018And I decide to wave.\u2019\u201D Either operand can also be a fragment of its sentence: \u201CJoin the sentence \u2018Maeve waits\u2019 with the sentence \u2018Until it\u2019s no longer.\u2019\u201D \u2014 the fragments may occur anywhere in their sentences; the matching sentences must be back to back in the same paragraph, and more than one matching pair opens a choose-the-target list. You can also name the neighbour directly instead of restating it: \u201CJoin the sentence about Erin relaxing with the next\u201D or \u201CJoin the sentence \u2018Maeve waits.\u2019 with the previous\u201D (the neighbour is the sentence immediately before or after the resolved source, in the same paragraph). The first operand stays verbatim \u2014 its terminal punctuation becomes a comma, the second operand starts with a lowercased ordinary word (proper nouns and \u201CI\u201D keep capitalization), and the merged sentence inherits the source\u2019s ?, !, \u2026, or combinations. The two operands must be directly next to each other. Wrapped operands keep their enclosure around the source only: \u201Che came late\u201D + \u201Cshe left\u201D produces \u201Che came late,\u201D she left.\u201D"]
    ]
  },
  {
    title: "Capitalization and spelling",
    examples: [
      ["Uppercase", "Uppercase the draft, or make the entire draft all caps."],
      ["Lowercase", "Lowercase paragraph 2, or make paragraph 2 lowercase."],
      ["Capitalize", "Capitalize \u201Cthe hawk\u201D to make every word title-cased: \u201CThe Hawk.\u201D"],
      ["Spelled form", "Replace Kalora with capitalized C-A-E-L-O-R-A."],
      ["Glossary hint", "Say \u201Chint\u201D or \u201Cclue\u201D and a description after the term, immediately or later in the same sentence: \u201Ctwo-door army clue Midland\u2019s enemy.\u201D Commas are optional; synonyms, plurals, and inflected forms can match the hint. The earlier term must be uniquely identifiable, including by spelling, sound, or a confident semantic match. Ambiguous terms or explanation endpoints are left for review."],
      [
        "As in reference",
        "Clarify a dictated term by repeating it or a clear inflection after \u201Cas in,\u201D for example \u201CJenga is my favorite, as in Jenga the game.\u201D The repeated term can appear earlier in the same clause. A unique target and clear boundary are required; otherwise the wording remains for review. Use \u201Chint\u201D or \u201Cclue\u201D for glossary descriptions."
      ]
    ]
  },
  {
    title: "Targets and multiple changes",
    examples: [
      [
        "Fuzzy target fallback",
        "If a spoken target has no exact match, JarvisType can use one uniquely similar written or sound-alike phrase, including a compounded transcript such as \u201Cmouthlet\u201D for \u201CMao let.\u201D"
      ],
      [
        "Punctuation in text targets",
        "Punctuation is ignored when identifying a phrase unless you name it: say \u201Cwell comma I guess\u201D to favor \u201CWell, I guess\u201D over \u201CWell I guess.\u201D Ambiguous targets are not guessed."
      ],
      [
        "Punctuation targets",
        "Say \u201Cthe second quote in paragraph 1\u201D, \u201Cthe last period in paragraph 1\u201D, or \u201Cthe quote after the phrase \u2018this is very good\u2019\u201D with move, replace, insert, or delete. To wrap a range ending at a unique punctuation mark, say \u201Cput quotations from \u2018well, I guess\u2019 to the ellipsis.\u201D"
      ],
      [
        "Multiple changes",
        "In paragraph 1 replace pending with approved, and in paragraph 2 replace incomplete with complete."
      ]
    ]
  }
];
var COMMAND_DETAILS = {
  "Spoken punctuation": [
    { label: "Sentence marks", text: "Say \u201Cperiod,\u201D \u201Ccomma,\u201D \u201Ccolon,\u201D \u201Csemicolon,\u201D \u201Cquestion mark,\u201D \u201Cexclamation mark,\u201D or \u201Cellipsis.\u201D" },
    { label: "Other marks", text: "Say \u201Capostrophe,\u201D \u201Casterisk,\u201D \u201Chyphen,\u201D \u201Cdash,\u201D \u201Cen dash,\u201D or \u201Cem dash.\u201D" },
    { label: "Parentheses and square brackets", text: "Say \u201Copen parenthesis\u201D or \u201Copen paren,\u201D \u201Cclose parenthesis\u201D or \u201Cclose paren,\u201D \u201Copen bracket,\u201D or \u201Cclose bracket.\u201D" },
    { label: "Angle brackets", text: "Say \u201Cbegin bracket\u201D and \u201Cend bracket,\u201D or use \u201Copen,\u201D \u201Cclose,\u201D \u201Cbegin,\u201D or \u201Cend angle bracket.\u201D" },
    { label: "Curly braces", text: "Say \u201Copen brace,\u201D \u201Copen curly brace,\u201D or \u201Copen curly bracket\u201D; use the corresponding \u201Cclose\u201D form for the other side." },
    { label: "Layout", text: "Say \u201Cnew line\u201D or \u201Cnew paragraph.\u201D" }
  ],
  Quotations: [
    { label: "Double quotes", text: "Say \u201Cquote\u201D or \u201Cquotation\u201D at both ends. You can also say \u201Cbegin speech\u201D (or \u201Cagain speech\u201D) and \u201Cend speech\u201D; \u201Cbeginning speech\u201D / \u201Cending speech\u201D and \u201Cbegins speech\u201D / \u201Cends speech\u201D work too. The closing command\u2019s sentence punctuation becomes the quotation\u2019s ending punctuation: \u201Cbegin speech, abcd, end speech?\u201D gives \u201CAbcd?\u201D. A pause comma before the closing command is dropped, but a following dialogue tag keeps it inside: \u201Cend speech, she said\u201D gives \u201CAbcd,\u201D she said." },
    { label: "Single quotes", text: "Say \u201Csingle quote\u201D or \u201Csingle quotation\u201D at both ends, or \u201Cbegin single\u201D and \u201Cend single.\u201D" },
    { label: "Explicit markers", text: "Use \u201Copen quote \u2026 close quote,\u201D \u201Copen quotation mark \u2026 close quotation mark,\u201D \u201Copen double quotation mark \u2026 close double quotation mark,\u201D \u201Copen single quote \u2026 close single quote,\u201D or \u201Copen single quotation mark \u2026 close single quotation mark.\u201D If transcription already rendered the marks, the command does not add another, so you still get exactly one pair; a command on its own, such as \u201Copen quote\u201D or \u201Cclose bracket,\u201D produces one mark." }
  ],
  "Open or close a wrapper pair in place": [
    { label: "One marker", text: "Say \u201Copen quote the first sentence\u201D or \u201Cclose quote the first sentence.\u201D Open inserts before the target; close inserts after it." },
    { label: "Other targets", text: "Try \u201Copen single quote the last sentence,\u201D \u201Copen bracket the first paragraph,\u201D or \u201Cclose angle bracket the last paragraph.\u201D" },
    { label: "Other markers", text: "The same pattern works with parentheses, brackets, braces, angle brackets, and single or double quotation marks." }
  ],
  "Wrap with quote marks or brackets": [
    { label: "A sentence or paragraph", text: "Say \u201Cput quotation marks around the first paragraph,\u201D \u201Cput single quotes around the first paragraph,\u201D or \u201Cput angle brackets around the second sentence.\u201D" },
    { label: "A range", text: "Say \u201Cput single quotes from Start here to end there,\u201D \u201Cput angle brackets between X and Y,\u201D or \u201Cput quotations around X and Y.\u201D When the start words appear more than once, a copy that begins a sentence opens the quotation: \u201Cput quotations from half a loaf to morning with you\u201D starts at the sentence \u201CHalf a loaf.\u201D rather than the same words mid-sentence." },
    { label: "Other wording", text: "Try \u201Cquote the first paragraph,\u201D \u201Cput the first paragraph in quotes,\u201D or \u201Cadd single quotes to the first paragraph.\u201D" },
    { label: "Supported pairs", text: "Double and single quotes, parentheses, square brackets, curly braces, and angle brackets." }
  ],
  "Quoted insert or replace text": [
    { label: "Insert", text: "Say \u201CInsert after tolerable the sentence \u2018My name is Ken.\u2019\u201D or \u201CInsert before tolerable the sentence \u2018My name is Ken.\u2019\u201D" },
    { label: "Replace", text: "Say \u201CReplace tolerable with the phrase \u2018my name is Ken.\u2019\u201D The outer quotation marks delimit the new text; they are not inserted." },
    { label: "Spoken enclosures", text: "Commands inside the new text still work: \u201Cbegin speech hello there end speech\u201D inserts quoted speech. Single quotes, parentheses, brackets, braces, and angle brackets work too." }
  ],
  Continue: [
    { label: "Format", text: "Say \u201CContinue the sentence \u2018I look at the man from across the room\u2019 with \u2018And I decide to wave.\u2019\u201D You can also name a fragment, or say \u201Ccontinue from\u201D or \u201Ccontinue after.\u201D" },
    { label: "Result", text: "The continuation joins the target with a comma: \u201CI look at the man from across the room, and I decide to wave.\u201D Existing quotes or brackets remain around the combined text." },
    { label: "Casing and punctuation", text: "The first ordinary word is lowercased; proper names and \u201CI\u201D keep their casing. A source ending in ?, !, \u2026, or a combination such as !? keeps that exact ending on the joined sentence." },
    { label: "Optional wording", text: "Words like \u201Cthe sentence,\u201D \u201Cthis phrase,\u201D or \u201Cthe word\u201D can introduce the target or the continuation; the introducing words are not inserted." }
  ],
  "About a sentence or part": [
    { label: "Describe a target", text: "Say \u201Cdelete the sentence about Erin unwinding,\u201D \u201Creplace the part about Erin unwinding with she rests,\u201D or \u201Cmove the part about Erin unwinding to the end of the paragraph.\u201D" },
    { label: "Continue or move", text: "Try \u201Ccontinue the sentence about Erin unwinding with and then she rests,\u201D or move text before, after, to the beginning, or to the end of a described sentence." },
    { label: "Join", text: "Say \u201Cjoin the sentence about Erin relaxing with the next,\u201D \u201Cjoin the sentence about Maeve waiting with the previous,\u201D or join two adjacent described sentences. Literal targets can be used for either operand." },
    { label: "Safety", text: "Uncertain or overlapping matches are flagged for review; unrelated ambiguous matches stop. Quote a literal target containing \u201Cabout\u201D to keep it exact." }
  ],
  Split: [
    { label: "Paragraph", text: "Say \u201Csplit,\u201D \u201Cbreak,\u201D or \u201Cdivide paragraph 1 after \u2018The launch checklist is ready.\u2019\u201D" },
    { label: "Sentence", text: "Say \u201Csplit the sentence \u2018To err is human; to forgive is divine\u2019 before \u2018to forgive.\u2019\u201D A fragment can identify the sentence or split point; \u201Cthe sentence about X before/after Y\u201D works too." },
    { label: "Result and ambiguity", text: "The two parts become separate sentences; a comma or semicolon at the split becomes a period, and the second sentence starts with a capital. Other terminal marks are preserved. If multiple locations match, you are asked to choose." }
  ],
  Join: [
    { label: "Paragraphs", text: "Say \u201Cjoin,\u201D \u201Cmerge,\u201D or \u201Ccombine paragraph 1 with the following paragraph.\u201D" },
    { label: "Adjacent sentences", text: "Say \u201Cjoin the sentence \u2018Maeve waits\u2019 with the sentence \u2018Until it\u2019s no longer.\u2019\u201D Fragments and \u201Cabout\u201D descriptions can identify either sentence; both must be adjacent in the same paragraph." },
    { label: "A neighboring sentence", text: "Say \u201Cjoin the sentence about Erin relaxing with the next\u201D or \u201Cjoin the sentence \u2018Maeve waits\u2019 with the previous.\u201D Multiple matches prompt a choice." },
    { label: "Result", text: "The first ending becomes a comma and the next ordinary word is lowercased; proper names and \u201CI\u201D keep their casing. The first sentence\u2019s ?, !, \u2026, or combination is inherited. A source wrapper remains around the source, not both sentences." }
  ],
  "Glossary hint": [
    { label: "Format", text: "Say \u201Chint\u201D or \u201Cclue\u201D and a description after the term, immediately or later in the same sentence. For example: \u201Ctwo-door army clue Midland\u2019s enemy.\u201D" },
    { label: "Matching", text: "Commas are optional. Synonyms, plurals, and inflected forms can match the hint; the earlier term must be uniquely identifiable by spelling, sound, or a confident semantic match." },
    { label: "Safety", text: "Ambiguous terms or explanation endpoints are left for review." }
  ],
  "As in reference": [
    { label: "Format", text: "Repeat a dictated term or a clear inflection after \u201Cas in\u201D: \u201CJenga is my favorite, as in Jenga the game.\u201D The repeated term can appear earlier in the same clause." },
    { label: "Safety", text: "A unique target and clear boundary are required; otherwise the wording remains for review. Use \u201Chint\u201D or \u201Cclue\u201D for glossary descriptions." }
  ],
  "Punctuation targets": [
    { label: "Position", text: "Use \u201Cthe second quote in paragraph 1\u201D or \u201Cthe last period in paragraph 1\u201D with move, replace, insert, or delete." },
    { label: "Relative target", text: "Refer to \u201Cthe quote after the phrase \u2018this is very good.\u2019\u201D You can say \u201Cthe word,\u201D \u201Cthe phrase,\u201D or nothing before the anchor: \u201Cdelete the question mark after sausage\u201D and \u201Cdelete the question mark after the word sausage\u201D both work. If the same words appear more than once, the punctuation you name picks the occurrence that actually has that mark." },
    { label: "Range endpoint", text: "Say \u201Cput quotations from \u2018well, I guess\u2019 to the ellipsis\u201D when the punctuation mark is unique." }
  ]
};
function describeEditDestination(destination) {
  if (!destination) return "";
  if (destination.punctuation) {
    const occurrence = destination.occurrence ? `${destination.occurrence} ` : "";
    const relative = destination.relativeToText ? ` ${destination.relativePosition} \u201C${destination.relativeToText}\u201D` : "";
    const paragraph = destination.paragraphOrdinal ? ` in paragraph ${destination.paragraphOrdinal}` : "";
    return ` \u2192 ${occurrence}${destination.punctuation.replaceAll("_", " ")}${relative}${paragraph}`;
  }
  const anchor = destination.exactText ?? destination.approximateText;
  if (anchor) {
    const paragraph = destination.paragraphOrdinal ? ` in paragraph ${destination.paragraphOrdinal}` : "";
    return ` \u2192 \u201C${anchor}\u201D${paragraph}`;
  }
  return destination.paragraphOrdinal ? ` \u2192 paragraph ${destination.paragraphOrdinal}` : "";
}
function sharesNearbyComposerAncestor(left, right) {
  const leftAncestors = /* @__PURE__ */ new Set();
  let current = left;
  for (let depth = 0; current && depth < 7; depth += 1, current = current.parentElement)
    leftAncestors.add(current);
  current = right;
  for (let depth = 0; current && depth < 7; depth += 1, current = current.parentElement) {
    if (leftAncestors.has(current) && current !== document.body && current !== document.documentElement)
      return true;
  }
  return false;
}
function isNativeSttComposerButton(button, composerLauncher) {
  if (button.closest(".jt-shell, .jt-floating") || button.classList.contains("jt-composer-launcher"))
    return false;
  if (!sharesNearbyComposerAncestor(button, composerLauncher)) return false;
  const accessibleText = [
    button.getAttribute("aria-label"),
    button.getAttribute("title"),
    button.getAttribute("data-tooltip"),
    button.getAttribute("data-tooltip-content")
  ].filter((value) => Boolean(value)).join(" ");
  if (/\b(?:speech[ -]?to[ -]?text|voice input|voice dictation|microphone|start (?:voice|dictation|recording)|record voice)\b/iu.test(
    accessibleText
  ))
    return true;
  return Boolean(
    button.querySelector(
      'svg[data-lucide="mic"], svg.lucide-mic, svg[class*="microphone" i], [data-icon="microphone" i], [data-icon="mic" i]'
    )
  );
}
function setup(ctx) {
  ctx.deferReady();
  const tab = ctx.ui.registerDrawerTab({
    id: "jarvistype-composer",
    title: "JarvisType",
    shortName: "Jarvis",
    description: "Compose and revise a private message before sending it.",
    keywords: ["voice", "dictation", "draft", "speech"],
    iconSvg: JARVISTYPE_ICON_SVG
  });
  const inputAction = ctx.ui.registerInputBarAction({
    id: "jarvistype-open",
    label: "JarvisType",
    subtitle: "Open private composition draft",
    iconSvg: JARVISTYPE_ICON_SVG
  });
  const composerToolsMount = ctx.ui.mount("chat_input_tools_left");
  const composerLauncherStyle = document.createElement("style");
  composerLauncherStyle.textContent = `
    .jt-composer-launcher { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; vertical-align: middle; width: 2.5rem; height: 2.5rem; padding: .45rem; border: 0; border-radius: .5rem; background: transparent; color: inherit; line-height: 1; cursor: pointer; opacity: .78; }
    .jt-composer-launcher .jt-brand-icon { width: 1.35rem; height: 1.35rem; flex: 0 0 auto; }
    .jt-composer-launcher:hover { background: color-mix(in srgb, currentColor 9%, transparent); opacity: 1; }
    .jt-composer-launcher:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; opacity: 1; }
    .jt-native-stt-hidden { display: none !important; }`;
  const composerLauncher = document.createElement("button");
  composerLauncher.type = "button";
  composerLauncher.className = "jt-composer-launcher";
  composerLauncher.setAttribute("aria-label", "Open JarvisType voice composer");
  composerLauncher.title = "Open JarvisType voice composer";
  composerLauncher.innerHTML = JARVISTYPE_ICON_SVG;
  composerToolsMount.append(composerLauncherStyle, composerLauncher);
  const hideNativeSttButton = () => {
    for (const button of document.querySelectorAll("button")) {
      if (button === composerLauncher || button.contains(composerLauncher)) continue;
      if (isNativeSttComposerButton(button, composerLauncher))
        button.classList.add("jt-native-stt-hidden");
    }
  };
  hideNativeSttButton();
  let nativeSttScanFrame = null;
  const nativeSttObserver = new MutationObserver(() => {
    if (nativeSttScanFrame !== null) return;
    nativeSttScanFrame = requestAnimationFrame(() => {
      nativeSttScanFrame = null;
      hideNativeSttButton();
    });
  });
  nativeSttObserver.observe(document.documentElement, { childList: true, subtree: true });
  const initialFloatingSize = getFloatingWidgetSize();
  const initialViewport = getViewportSize();
  const floatingWidget = ctx.ui.createFloatWidget({
    width: initialFloatingSize.width,
    height: initialFloatingSize.height,
    initialPosition: {
      x: Math.max(12, initialViewport.width - initialFloatingSize.width - 24),
      y: Math.max(12, initialViewport.height - initialFloatingSize.height - 24)
    },
    snapToEdge: true,
    tooltip: "JarvisType voice composer",
    chromeless: true,
    touchScrollMode: "native"
  });
  floatingWidget.root.classList.add("jt-floating-host");
  floatingWidget.root.tabIndex = 0;
  floatingWidget.root.setAttribute("aria-label", "Scrollable JarvisType workspace");
  floatingWidget.root.style.boxSizing = "border-box";
  floatingWidget.root.style.width = "100%";
  floatingWidget.root.style.height = "100%";
  floatingWidget.root.style.minHeight = "0";
  floatingWidget.root.style.overflowX = "hidden";
  floatingWidget.root.style.setProperty("overflow-y", "auto", "important");
  floatingWidget.root.style.overscrollBehavior = "contain";
  floatingWidget.root.style.touchAction = "pan-y";
  floatingWidget.root.style.scrollbarGutter = "stable";
  floatingWidget.root.style.setProperty("-webkit-overflow-scrolling", "touch");
  floatingWidget.root.innerHTML = floatingMarkup();
  floatingWidget.setVisible(false);
  tab.root.innerHTML = shellMarkup();
  const shellStyle = tab.root.querySelector("style");
  if (shellStyle) floatingWidget.root.prepend(shellStyle.cloneNode(true));
  const composerSurface = requireElement(tab.root, "[data-composer-surface]");
  const composerBootstrap = requireElement(tab.root, "[data-composer-bootstrap]");
  const drawerOpenButton = requireElement(tab.root, "[data-open-floating]");
  const floatingComposerMount = requireElement(
    floatingWidget.root,
    "[data-floating-composer-mount]"
  );
  const floatingCloseButton = requireElement(
    floatingWidget.root,
    "[data-close-floating]"
  );
  const floatingCommandButton = requireElement(
    floatingWidget.root,
    "[data-command-toggle]"
  );
  const floatingCommandPanel = requireElement(
    floatingWidget.root,
    "[data-command-panel]"
  );
  const floatingCommandSearch = requireElement(
    floatingWidget.root,
    "[data-command-search]"
  );
  const backendStatus = requireElement(tab.root, "[data-backend-status]");
  const hostVersions = requireElement(tab.root, "[data-host-versions]");
  const activeChatStatus = requireElement(tab.root, "[data-active-chat]");
  const ownerChatStatus = requireElement(tab.root, "[data-owner-chat]");
  const permissionStatus = requireElement(tab.root, "[data-permission-status]");
  const shellStatus = requireElement(tab.root, "[data-shell-status]");
  const mismatchNotice = requireElement(tab.root, "[data-chat-mismatch]");
  const retryButton = requireElement(tab.root, "[data-retry-backend]");
  const switchDraftButton = requireElement(tab.root, "[data-switch-draft]");
  const editor = requireElement(tab.root, "[data-draft-editor]");
  const draftMeta = requireElement(tab.root, "[data-draft-meta]");
  const paragraphList = requireElement(tab.root, "[data-paragraph-list]");
  const recordButton = requireElement(tab.root, "[data-record-message]");
  const recordEditButton = requireElement(tab.root, "[data-record-edit]");
  const cancelEditRecordingButton = requireElement(
    tab.root,
    "[data-cancel-edit-recording]"
  );
  const cancelRecordingButton = requireElement(
    tab.root,
    "[data-cancel-recording]"
  );
  const voiceStatus = requireElement(tab.root, "[data-voice-status]");
  const voiceElapsed = requireElement(tab.root, "[data-voice-elapsed]");
  const voiceProvider = requireElement(tab.root, "[data-voice-provider]");
  const voiceProvisional = requireElement(tab.root, "[data-voice-provisional]");
  const voiceFinal = requireElement(tab.root, "[data-voice-final]");
  const voiceSegmentCount = requireElement(tab.root, "[data-voice-segment-count]");
  const diffPanel = requireElement(tab.root, "[data-diff-panel]");
  const diffParagraphs = requireElement(tab.root, "[data-diff-paragraphs]");
  const diffRemoved = requireElement(tab.root, "[data-diff-removed]");
  const diffAdded = requireElement(tab.root, "[data-diff-added]");
  const undoButton = requireElement(tab.root, "[data-undo]");
  const redoButton = requireElement(tab.root, "[data-redo]");
  const historyButton = requireElement(tab.root, "[data-history-toggle]");
  const historyPanel = requireElement(tab.root, "[data-history-panel]");
  const historyList = requireElement(tab.root, "[data-history-list]");
  const sendButton = requireElement(tab.root, "[data-send]");
  const proposalPanel = requireElement(tab.root, "[data-normalization-proposal]");
  const proposalRaw = requireElement(tab.root, "[data-proposal-raw]");
  const proposalCandidate = requireElement(tab.root, "[data-proposal-candidate]");
  const proposalMeta = requireElement(tab.root, "[data-proposal-meta]");
  const acceptProposalButton = requireElement(tab.root, "[data-proposal-accept]");
  const rejectProposalButton = requireElement(tab.root, "[data-proposal-reject]");
  const editProposalPanel = requireElement(tab.root, "[data-edit-proposal]");
  const editCandidatesPanel = requireElement(tab.root, "[data-edit-candidates]");
  const editCandidatesInstruction = requireElement(
    tab.root,
    "[data-edit-candidates-instruction]"
  );
  const editCandidatesList = requireElement(tab.root, "[data-edit-candidates-list]");
  const cancelEditCandidatesButton = requireElement(
    tab.root,
    "[data-edit-candidates-cancel]"
  );
  const editProposalInstruction = requireElement(tab.root, "[data-edit-instruction]");
  const editProposalOperations = requireElement(tab.root, "[data-edit-operations]");
  const editProposalBefore = requireElement(tab.root, "[data-edit-before]");
  const editProposalAfter = requireElement(tab.root, "[data-edit-after]");
  const acceptEditButton = requireElement(tab.root, "[data-edit-accept]");
  const rejectEditButton = requireElement(tab.root, "[data-edit-reject]");
  const decisionBar = requireElement(tab.root, "[data-decision-bar]");
  const decisionSummary = requireElement(tab.root, "[data-decision-summary]");
  const contextCountInput = requireElement(tab.root, "[data-context-count]");
  const referenceCacheLimitInput = requireElement(
    tab.root,
    "[data-reference-cache-limit]"
  );
  const referenceAdmissionOccurrencesInput = requireElement(
    tab.root,
    "[data-reference-admission-occurrences]"
  );
  const contextualToggle = requireElement(tab.root, "[data-context-enabled]");
  const normalizationTimeoutInput = requireElement(tab.root, "[data-normalization-timeout]");
  const grammarRepairWarning = requireElement(
    tab.root,
    "[data-grammar-repair-warning]"
  );
  const grammarRepairSelect = requireElement(
    tab.root,
    "[data-grammar-repair-mode]"
  );
  const debugEnabledToggle = requireElement(tab.root, "[data-debug-enabled]");
  const debugOutput = requireElement(tab.root, "[data-debug-output]");
  const debugRefreshButton = requireElement(tab.root, "[data-debug-refresh]");
  const debugCopyButton = requireElement(tab.root, "[data-debug-copy]");
  const debugClearButton = requireElement(tab.root, "[data-debug-clear]");
  const debugStatus = requireElement(tab.root, "[data-debug-status]");
  const normalizationConnectionSelect = requireElement(
    tab.root,
    "[data-normalization-connection]"
  );
  const decisionConnectionSelect = requireElement(
    tab.root,
    "[data-decision-connection]"
  );
  const normalizationModelSlot = requireElement(tab.root, "[data-normalization-model]");
  const glossaryCanonicalInput = requireElement(
    tab.root,
    "[data-glossary-canonical]"
  );
  const glossaryVariantsInput = requireElement(
    tab.root,
    "[data-glossary-variants]"
  );
  const glossaryForbiddenInput = requireElement(
    tab.root,
    "[data-glossary-forbidden]"
  );
  const glossaryHintInput = requireElement(tab.root, "[data-glossary-hint]");
  const glossaryGlobalInput = requireElement(tab.root, "[data-glossary-global]");
  const glossaryDefaultScopeSelect = requireElement(
    tab.root,
    "[data-glossary-default-scope]"
  );
  const glossaryScopeNotice = requireElement(tab.root, "[data-glossary-scope-notice]");
  const glossarySaveButton = requireElement(tab.root, "[data-glossary-save]");
  const glossaryCancelButton = requireElement(tab.root, "[data-glossary-cancel]");
  const glossaryUndoButton = requireElement(tab.root, "[data-glossary-undo]");
  const glossaryList = requireElement(tab.root, "[data-glossary-list]");
  const glossarySearchInput = requireElement(tab.root, "[data-glossary-search]");
  const floatingGlossarySearchInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-search]"
  );
  const floatingGlossaryList = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-list]"
  );
  const floatingGlossaryCanonicalInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-canonical]"
  );
  const floatingGlossaryVariantsInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-variants]"
  );
  const floatingGlossaryForbiddenInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-forbidden]"
  );
  const floatingGlossaryHintInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-hint]"
  );
  const floatingGlossaryGlobalInput = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-global]"
  );
  const floatingGlossaryDefaultScopeSelect = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-default-scope]"
  );
  const floatingGlossaryScopeNotice = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-scope-notice]"
  );
  const floatingGlossarySaveButton = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-save]"
  );
  const floatingGlossaryCancelButton = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-cancel]"
  );
  const floatingGlossaryUndoButton = requireElement(
    floatingWidget.root,
    "[data-floating-glossary-undo]"
  );
  const phaseFourStatus = requireElement(tab.root, "[data-phase4-status]");
  floatingComposerMount.append(composerSurface);
  composerBootstrap.remove();
  const state = {
    activeChatId: ctx.getActiveChat().chatId,
    voiceChatId: null,
    snapshot: null,
    backendState: "connecting",
    backendVersion: null,
    frontendVersion: null,
    permissions: {
      declared: ["media", "chats", "chat_mutation", "generation"],
      granted: []
    },
    statusMessage: "Connecting to the JarvisType backend\u2026",
    loading: false,
    saving: false,
    automatedBusy: false,
    sending: false,
    sendOutcomeUnknown: false,
    historyExpanded: false,
    voicePhase: "idle",
    voiceElapsedMs: 0,
    voiceProvider: null,
    voiceProvisionalText: "",
    voiceFinalText: "",
    voiceMessage: "Ready to record a message segment.",
    pendingProposal: null,
    pendingEditProposal: null,
    pendingEditCandidates: null,
    settings: {
      contextMessageCount: 5,
      referenceCacheLimit: 30,
      referenceAdmissionOccurrences: 1,
      contextualNormalizationEnabled: true,
      grammarRepairMode: "off",
      glossaryDefaultScope: "local",
      decisionConnectionId: null,
      normalizationConnectionId: null,
      normalizationModelOverride: "",
      normalizationModelTimeoutSeconds: DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS,
      debugLoggingEnabled: false
    },
    normalizationConnections: [],
    decisionConnections: [],
    glossary: [],
    canUndoGlossary: false,
    decisionModelAvailable: null,
    phaseFourMessage: "Loading context and glossary settings\u2026"
  };
  const normalizationModelPicker = ctx.components.mountModelCombobox(normalizationModelSlot, {
    value: state.settings.normalizationModelOverride,
    connection: { kind: "llm" },
    appearance: "standard",
    placeholder: "Use the connection model or search available models",
    emptyMessage: "No models were returned for this connection.",
    loadingMessage: "Loading available models\u2026",
    browseHint: "Search models available through the selected Lumiverse connection.",
    onChange: (model) => {
      state.settings.normalizationModelOverride = model;
      scheduleSettingsSave(0);
    }
  });
  let modelPickerConnectionId = null;
  let alive = true;
  let currentHealthRequestId = null;
  let latestDraftLoadId = 0;
  let chatTransitionId = 0;
  let desiredText = "";
  let mutationDrainPromise = null;
  let editGroupId = null;
  let editGroupTimer = null;
  let paragraphRenderTimer = null;
  let paragraphRenderDeadline = null;
  let renderedParagraphText = null;
  let sendFlowActive = false;
  let activeRecording = null;
  let recordingTimer = null;
  let recordingDeadline = null;
  let recordingStartedAt = 0;
  let editingGlossaryEntryId;
  const lastRecordingByChat = /* @__PURE__ */ new Map();
  let drawerGlossaryQuery = "";
  let floatingGlossaryQuery = "";
  const disposers = [];
  const sendCancellation = (requestId) => {
    if (!alive) return;
    send({
      protocolVersion: PROTOCOL_VERSION,
      type: "app.operation.cancel",
      requestId: createRequestId("cancel"),
      targetRequestId: requestId
    });
  };
  const registry = new RequestRegistry(REQUEST_TIMEOUT_MS, sendCancellation);
  const normalizationRegistry = new RequestRegistry(
    NORMALIZATION_TIMEOUT_MS,
    sendCancellation
  );
  let activeNormalizationRequestId = null;
  let activeNormalizationMode = null;
  const sendRegistry = new RequestRegistry(SEND_TIMEOUT_MS, sendCancellation);
  const hasChatMismatch = () => Boolean(
    state.snapshot?.dirty && state.snapshot.chatId && state.activeChatId !== state.snapshot.chatId
  );
  const hasNativeStt = () => Boolean((ctx.host.capabilities["speech-to-text-v1"] ?? 0) >= 1 && ctx.stt);
  const voiceBusy = () => state.voicePhase === "starting" || state.voicePhase === "recording" || state.voicePhase === "processing" || state.voicePhase === "committing" || state.voicePhase === "review";
  const flushParagraphPreview = () => {
    if (paragraphRenderTimer) clearTimeout(paragraphRenderTimer);
    if (paragraphRenderDeadline) clearTimeout(paragraphRenderDeadline);
    paragraphRenderTimer = null;
    paragraphRenderDeadline = null;
    if (!alive || renderedParagraphText === desiredText) return;
    renderParagraphs(paragraphList, desiredText, applyParagraphEdit);
    renderedParagraphText = desiredText;
  };
  const scheduleParagraphPreview = () => {
    if (renderedParagraphText === desiredText) return;
    if (paragraphRenderTimer) clearTimeout(paragraphRenderTimer);
    paragraphRenderTimer = setTimeout(flushParagraphPreview, 200);
    paragraphRenderDeadline ??= setTimeout(flushParagraphPreview, 750);
  };
  const render = () => {
    backendStatus.textContent = state.backendState === "ready" ? "Ready" : state.backendState === "connecting" ? "Connecting\u2026" : "Unavailable";
    backendStatus.dataset.state = state.backendState;
    hostVersions.textContent = state.backendVersion && state.frontendVersion ? `Lumiverse backend ${state.backendVersion} \xB7 frontend ${state.frontendVersion}` : "Host versions pending";
    activeChatStatus.textContent = state.activeChatId ? `Active chat: ${state.activeChatId}` : "Active chat: none";
    ownerChatStatus.textContent = state.snapshot ? `Draft owner: ${state.snapshot.chatId}` : "Draft owner: not loaded";
    const granted = state.permissions.granted;
    permissionStatus.textContent = `Permissions: media ${grantLabel(granted, "media")} \xB7 chats ${grantLabel(granted, "chats")} \xB7 send ${grantLabel(granted, "chat_mutation")} \xB7 generation ${grantLabel(granted, "generation")}`;
    shellStatus.textContent = state.statusMessage;
    retryButton.hidden = state.backendState !== "unavailable";
    const mismatch = hasChatMismatch();
    mismatchNotice.hidden = !mismatch;
    switchDraftButton.hidden = !state.activeChatId || state.activeChatId === state.snapshot?.chatId;
    const editorEnabled = state.backendState === "ready" && state.snapshot !== null && !state.loading && !state.automatedBusy && !state.sending && !voiceBusy();
    editor.disabled = !editorEnabled;
    draftMeta.textContent = state.snapshot ? `Version ${state.snapshot.draftVersion} \xB7 ${desiredText.length.toLocaleString()} / ${MAX_DRAFT_CHARACTERS.toLocaleString()} characters${state.saving ? " \xB7 Saving\u2026" : " \xB7 Saved"}` : "Draft not loaded";
    scheduleParagraphPreview();
    renderDiff(state.snapshot, diffPanel, diffParagraphs, diffRemoved, diffAdded);
    renderHistory(historyList, state.snapshot);
    historyPanel.hidden = !state.historyExpanded;
    historyButton.textContent = state.historyExpanded ? "Hide" : "History";
    historyButton.disabled = !state.snapshot || state.snapshot.history.length === 0;
    redoButton.disabled = !editorEnabled || state.saving || !state.snapshot?.canRedo || desiredText !== state.snapshot.cleanText;
    const recordingOwnerReady = state.backendState === "ready" && state.snapshot !== null && !state.loading && !state.saving && !state.automatedBusy && !state.sending && !mismatch && state.activeChatId === state.snapshot.chatId && desiredText === state.snapshot.cleanText;
    const undoIsRecording = Boolean(state.snapshot?.canUndoRecording);
    undoButton.disabled = !editorEnabled || state.saving || (undoIsRecording ? !recordingOwnerReady || voiceBusy() : !state.snapshot?.canUndo) || desiredText !== state.snapshot?.cleanText;
    const messageLive = activeRecording?.mode !== "edit";
    recordButton.dataset.recordingState = messageLive && state.voicePhase === "starting" ? "starting" : messageLive && state.voicePhase === "recording" ? "recording" : "";
    const messageIsLive = state.voicePhase === "recording" && activeRecording?.mode === "message";
    const editIsLive = state.voicePhase === "recording" && activeRecording?.mode === "edit";
    recordButton.textContent = state.voicePhase === "starting" && activeRecording?.mode !== "edit" ? "Preparing" : messageIsLive ? "\u25A0" : state.voicePhase === "processing" ? "Transcribing\u2026" : state.voicePhase === "committing" && activeNormalizationMode !== "edit" ? "Normalizing\u2026" : state.voicePhase === "review" ? "Review required" : "Record";
    const recordingInProgress = activeRecording !== null && (state.voicePhase === "starting" || state.voicePhase === "recording");
    const normalizationCancellable = state.voicePhase === "committing" && activeNormalizationRequestId !== null && activeNormalizationMode === "message";
    const editCancellable = state.voicePhase === "committing" && activeNormalizationRequestId !== null && activeNormalizationMode === "edit";
    recordButton.disabled = normalizationCancellable ? false : recordingInProgress ? activeRecording?.mode !== "message" : !hasNativeStt() || !recordingOwnerReady || voiceBusy() || state.voicePhase === "processing" || state.voicePhase === "committing" || state.voicePhase === "review";
    const editLive = activeRecording?.mode === "edit";
    recordEditButton.dataset.recordingState = editLive && state.voicePhase === "starting" ? "starting" : editLive && state.voicePhase === "recording" ? "recording" : "";
    recordButton.setAttribute("aria-label", normalizationCancellable ? "Cancel normalization" : messageIsLive ? "Stop recording" : "Record");
    recordButton.title = normalizationCancellable ? "Cancel normalization" : messageIsLive ? "Stop recording" : "";
    recordButton.parentElement?.setAttribute("data-live", String(messageIsLive));
    recordButton.parentElement?.setAttribute("data-normalizing", String(normalizationCancellable));
    recordEditButton.setAttribute("aria-label", editCancellable ? "Cancel edit interpretation" : editIsLive ? "Stop edit recording" : "Edit");
    recordEditButton.title = editCancellable ? "Cancel edit interpretation" : editIsLive ? "Stop edit recording" : "";
    recordEditButton.parentElement?.setAttribute("data-live", String(editIsLive));
    recordEditButton.parentElement?.setAttribute("data-normalizing", String(editCancellable));
    recordEditButton.textContent = state.voicePhase === "starting" && activeRecording?.mode === "edit" ? "Preparing" : editIsLive ? "\u25A0" : editCancellable ? "Normalizing\u2026" : state.voicePhase === "review" && state.pendingEditProposal ? "Review required" : "Edit";
    recordEditButton.disabled = editCancellable ? false : recordingInProgress ? activeRecording?.mode !== "edit" : !hasNativeStt() || !recordingOwnerReady || !desiredText.trim() || voiceBusy() || state.voicePhase === "processing" || state.voicePhase === "committing" || state.voicePhase === "review";
    cancelRecordingButton.style.visibility = messageIsLive || normalizationCancellable ? "visible" : "hidden";
    cancelRecordingButton.disabled = !messageIsLive && !normalizationCancellable;
    cancelRecordingButton.textContent = normalizationCancellable ? "Normalizing\u2026" : "\u2715";
    cancelRecordingButton.setAttribute("aria-label", normalizationCancellable ? "Cancel normalization" : "Cancel recording");
    cancelRecordingButton.title = normalizationCancellable ? "Cancel normalization" : "Cancel recording";
    cancelEditRecordingButton.style.visibility = editIsLive || editCancellable ? "visible" : "hidden";
    cancelEditRecordingButton.disabled = !editIsLive && !editCancellable;
    cancelEditRecordingButton.textContent = editCancellable ? "Normalizing\u2026" : "\u2715";
    cancelEditRecordingButton.setAttribute("aria-label", editCancellable ? "Cancel edit interpretation" : "Cancel edit recording");
    cancelEditRecordingButton.title = editCancellable ? "Cancel edit interpretation" : "Cancel edit recording";
    voiceStatus.textContent = state.voiceMessage;
    voiceStatus.dataset.phase = state.voicePhase;
    voiceElapsed.textContent = `Elapsed: ${formatDuration(state.voiceElapsedMs)}`;
    voiceProvider.textContent = state.voiceProvider ? `Provider: ${state.voiceProvider}` : hasNativeStt() ? "Provider: Lumiverse selection" : "Speech-to-text unavailable on this host";
    voiceProvisional.textContent = state.voiceProvisionalText || "No interim transcript received.";
    voiceProvisional.hidden = state.voiceProvisionalText.length === 0;
    voiceFinal.textContent = state.voiceFinalText || "No completed recording yet.";
    voiceSegmentCount.textContent = `Committed recording segments: ${state.snapshot?.recordingSegments.length ?? 0}`;
    const proposal = state.pendingProposal;
    proposalPanel.hidden = !proposal;
    proposalRaw.textContent = proposal?.rawTranscript ?? "";
    proposalCandidate.textContent = proposal?.candidateText ?? "";
    proposalMeta.textContent = proposal ? `${proposal.contextMessageCount} context message(s), ${proposal.contextCharacterCount} characters${proposal.contextTruncated ? ", truncated to the privacy limit" : ""}. ${proposal.reasons.length ? `Changes: ${proposal.reasons.join(", ")}.` : ""}${proposal.ambiguities.length ? ` Review: ${proposal.ambiguities.join(" ")}` : ""}` : "";
    acceptProposalButton.disabled = !proposal || state.automatedBusy;
    rejectProposalButton.disabled = !proposal || state.automatedBusy;
    const editProposal = state.pendingEditProposal;
    editProposalPanel.hidden = !editProposal;
    editProposalInstruction.textContent = editProposal?.instructionTranscript ?? "";
    editProposalOperations.textContent = editProposal ? [
      ...editProposal.operations.map(
        (operation) => `${operation.type} \xB7 paragraph ${operation.paragraphOrdinal}${describeEditDestination(operation.destination)} \xB7 ${operation.beforeText || "\u2205"} \u2192 ${operation.afterText || "\u2205"}`
      ),
      ...(editProposal.grammarRepairChanges ?? []).map(
        (change) => `grammar repair \xB7 ${change}`
      )
    ].join("\n") : "";
    editProposalBefore.textContent = editProposal?.beforeText ?? "";
    editProposalAfter.textContent = editProposal?.afterText ?? "";
    acceptEditButton.disabled = !editProposal || state.automatedBusy || state.saving || desiredText !== state.snapshot?.cleanText || editProposal.expectedVersion !== state.snapshot?.draftVersion;
    rejectEditButton.disabled = !editProposal || state.automatedBusy;
    acceptEditButton.hidden = !editProposal;
    rejectEditButton.hidden = !editProposal;
    acceptProposalButton.hidden = !proposal;
    rejectProposalButton.hidden = !proposal;
    const activeReview = proposal ? proposalPanel : editProposal ? editProposalPanel : null;
    decisionBar.hidden = !activeReview;
    if (activeReview && decisionBar.previousElementSibling !== activeReview)
      activeReview.after(decisionBar);
    decisionSummary.textContent = editProposal ? editProposal.failedCommand ? `Review the partial edit. Command ${editProposal.failedCommand.index} (${editProposal.plan.operations[editProposal.failedCommand.index - 1]?.type ?? "edit"}) failed: ${editProposal.failedCommand.reason}. Later commands were not run.` : `Review the edit: ${editProposal.explanation}` : proposal ? "Review the normalized transcript before it is appended." : "";
    const editCandidates = state.pendingEditCandidates;
    editCandidatesPanel.hidden = !editCandidates;
    editCandidatesInstruction.textContent = editCandidates?.instructionTranscript ?? "";
    editCandidatesList.replaceChildren();
    for (const candidate of editCandidates?.candidates ?? []) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.editCandidateId = candidate.id;
      button.textContent = `Paragraph ${candidate.paragraphOrdinal}: ${candidate.preview}`;
      button.disabled = state.automatedBusy;
      editCandidatesList.append(button);
    }
    cancelEditCandidatesButton.disabled = !editCandidates || state.automatedBusy;
    contextCountInput.value = String(state.settings.contextMessageCount);
    referenceCacheLimitInput.value = String(state.settings.referenceCacheLimit ?? 30);
    referenceAdmissionOccurrencesInput.value = String(
      state.settings.referenceAdmissionOccurrences ?? 1
    );
    contextualToggle.checked = state.settings.contextualNormalizationEnabled;
    normalizationTimeoutInput.value = String(state.settings.normalizationModelTimeoutSeconds ?? DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS);
    grammarRepairSelect.value = state.settings.grammarRepairMode;
    const hasActiveChat = Boolean(state.activeChatId);
    const displayedGlossaryScope = hasActiveChat ? state.settings.glossaryDefaultScope ?? "local" : "global";
    glossaryDefaultScopeSelect.value = displayedGlossaryScope;
    floatingGlossaryDefaultScopeSelect.value = displayedGlossaryScope;
    glossaryDefaultScopeSelect.disabled = !hasActiveChat;
    floatingGlossaryDefaultScopeSelect.disabled = !hasActiveChat;
    glossaryScopeNotice.hidden = hasActiveChat;
    floatingGlossaryScopeNotice.hidden = hasActiveChat;
    glossaryGlobalInput.disabled = !hasActiveChat;
    floatingGlossaryGlobalInput.disabled = !hasActiveChat;
    if (!editingGlossaryEntryId && !glossaryCanonicalInput.value && !floatingGlossaryCanonicalInput.value) {
      const useGlobal = !hasActiveChat || displayedGlossaryScope === "global";
      glossaryGlobalInput.checked = useGlobal;
      floatingGlossaryGlobalInput.checked = useGlobal;
    }
    grammarRepairWarning.hidden = state.settings.grammarRepairMode !== "when_needed" || state.decisionModelAvailable !== false;
    debugEnabledToggle.checked = state.settings.debugLoggingEnabled === true;
    debugRefreshButton.disabled = state.settings.debugLoggingEnabled !== true;
    debugCopyButton.disabled = false;
    debugClearButton.disabled = state.settings.debugLoggingEnabled !== true;
    renderConnectionOptions(
      normalizationConnectionSelect,
      state.normalizationConnections,
      state.settings.normalizationConnectionId
    );
    renderConnectionOptions(
      decisionConnectionSelect,
      state.decisionConnections,
      state.settings.decisionConnectionId ?? null,
      "Default decision connection"
    );
    if (modelPickerConnectionId !== state.settings.normalizationConnectionId) {
      modelPickerConnectionId = state.settings.normalizationConnectionId;
      normalizationModelPicker.update({
        connection: modelPickerConnectionId ? { kind: "llm", id: modelPickerConnectionId } : { kind: "llm" }
      });
    }
    if (normalizationModelPicker.getValue() !== state.settings.normalizationModelOverride) {
      normalizationModelPicker.update({ value: state.settings.normalizationModelOverride });
    }
    phaseFourStatus.textContent = state.phaseFourMessage;
    glossaryUndoButton.disabled = !state.canUndoGlossary || state.automatedBusy;
    floatingGlossaryUndoButton.disabled = !state.canUndoGlossary || state.automatedBusy;
    glossarySaveButton.textContent = editingGlossaryEntryId ? "Update entry" : "Add entry";
    floatingGlossarySaveButton.textContent = editingGlossaryEntryId ? "Update entry" : "Add entry";
    glossaryCancelButton.hidden = !editingGlossaryEntryId;
    floatingGlossaryCancelButton.hidden = !editingGlossaryEntryId;
    renderGlossary(glossaryList, state.glossary, drawerGlossaryQuery, hasActiveChat);
    renderGlossary(floatingGlossaryList, state.glossary, floatingGlossaryQuery, hasActiveChat);
    sendButton.disabled = !editorEnabled || state.saving || mismatch || desiredText.trim().length === 0 || desiredText !== state.snapshot?.cleanText || state.sendOutcomeUnknown || sendFlowActive || voiceBusy();
    scheduleFloatingContentFit();
  };
  const send = (request) => {
    if (alive) ctx.sendToBackend(request);
  };
  const performRequest = async (request, isSend = false) => {
    const targetRegistry = isSend ? sendRegistry : registry;
    const timeoutMs = request.type === "edit.candidate.select.request" ? (state.settings.normalizationModelTimeoutSeconds ?? DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS) * 1e3 + 3e4 : void 0;
    const outcome = targetRegistry.wait(request.requestId, timeoutMs);
    send(request);
    return outcome;
  };
  const performNormalizationRequest = async (request) => {
    const providerTimeout = (state.settings.normalizationModelTimeoutSeconds ?? DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS) * 1e3;
    const timeoutMs = request.type === "transcript.normalize.request" ? providerTimeout + 3e4 : request.type === "edit.interpret.request" ? 2 * providerTimeout + 3e4 : NORMALIZATION_TIMEOUT_MS;
    const outcome = normalizationRegistry.wait(request.requestId, timeoutMs);
    send(request);
    return outcome;
  };
  const applySnapshot = (snapshot, syncEditor) => {
    state.snapshot = snapshot;
    if (state.voiceChatId !== snapshot.chatId) {
      const cachedRecording = lastRecordingByChat.get(snapshot.chatId);
      const committedTranscript = snapshot.recordingSegments.at(-1)?.rawTranscript ?? "";
      state.voiceChatId = snapshot.chatId;
      state.voicePhase = "idle";
      state.voiceElapsedMs = cachedRecording?.elapsedMs ?? 0;
      state.voiceProvider = cachedRecording?.provider ?? null;
      state.voiceProvisionalText = "";
      state.voiceFinalText = cachedRecording?.text ?? committedTranscript;
      state.voiceMessage = state.voiceFinalText ? "Showing the last completed recording for this chat." : "Ready to record a message segment.";
    }
    if (syncEditor) {
      desiredText = snapshot.cleanText;
      editor.value = snapshot.cleanText;
    }
    if (desiredText === snapshot.cleanText) clearDraftBackup(snapshot.chatId);
  };
  const loadDraft = async (chatId) => {
    if (!alive) return;
    const loadId = ++latestDraftLoadId;
    state.pendingProposal = null;
    state.pendingEditProposal = null;
    state.pendingEditCandidates = null;
    if (state.voicePhase === "review") state.voicePhase = "idle";
    state.loading = true;
    state.statusMessage = "Loading the chat-owned draft\u2026";
    render();
    const requestId = createRequestId("load");
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "draft.load.request",
      requestId,
      chatId
    });
    if (!alive || loadId !== latestDraftLoadId || state.activeChatId !== chatId) return;
    state.loading = false;
    if (outcome.status === "resolved" && outcome.value.type === "draft.snapshot.response") {
      applySnapshot(outcome.value.snapshot, true);
      state.sendOutcomeUnknown = false;
      const backup = loadDraftBackup(chatId);
      if (backup !== null && backup !== outcome.value.snapshot.cleanText) {
        desiredText = backup;
        editor.value = backup;
        state.statusMessage = "Recovering locally buffered text into the private draft\u2026";
        void drainMutations();
      } else {
        state.statusMessage = outcome.value.snapshot.dirty ? "Restored the private draft for this chat." : "Draft ready. Nothing is sent until you confirm.";
      }
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      state.statusMessage = outcome.value.message;
    } else if (outcome.status === "timed-out") {
      state.statusMessage = "Draft loading timed out. Retry the backend connection.";
    }
    render();
  };
  const refreshPermissions = async () => {
    try {
      state.permissions = sanitizeGrantedPermissions(await ctx.permissions.getGranted());
    } catch {
      state.statusMessage = "Permission status is temporarily unavailable.";
    }
    if (alive) render();
  };
  const loadPhaseFourState = async () => {
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "phase4.load.request",
      requestId: createRequestId("phase4-load"),
      chatId: state.activeChatId ?? void 0
    });
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "phase4.state.response") {
      state.settings = outcome.value.settings;
      state.normalizationConnections = outcome.value.connections;
      state.decisionConnections = outcome.value.decisionConnections;
      state.glossary = outcome.value.glossary;
      state.canUndoGlossary = outcome.value.canUndoGlossary;
      state.phaseFourMessage = outcome.value.notice ?? "Context and glossary settings ready.";
    } else {
      state.phaseFourMessage = "Context and glossary settings could not be loaded. Retry the backend connection.";
    }
    render();
  };
  const refreshHostState = async () => {
    const nextChatId = ctx.getActiveChat().chatId;
    const changed = nextChatId !== state.activeChatId;
    state.activeChatId = nextChatId;
    if (changed) {
      state.voiceChatId = null;
      state.voicePhase = "idle";
      state.voiceElapsedMs = 0;
      state.voiceProvider = null;
      state.voiceProvisionalText = "";
      state.voiceFinalText = "";
      state.voiceMessage = nextChatId ? "Loading the last recording for this chat\u2026" : "Ready to record a message segment.";
    }
    const transitionId = changed ? ++chatTransitionId : chatTransitionId;
    await refreshPermissions();
    if (!alive) return;
    if (changed) {
      await loadPhaseFourState();
      if (!alive || transitionId !== chatTransitionId) return;
    }
    if (!changed) {
      if (!nextChatId || state.automatedBusy || state.sending || voiceBusy() || state.pendingProposal || state.pendingEditProposal || state.pendingEditCandidates)
        return;
      await drainMutations();
      if (!alive || ctx.getActiveChat().chatId !== nextChatId || state.saving || state.snapshot !== null && desiredText !== state.snapshot.cleanText)
        return;
      await loadDraft(nextChatId);
      return;
    }
    await drainMutations();
    if (!alive || transitionId !== chatTransitionId || ctx.getActiveChat().chatId !== nextChatId)
      return;
    if (!nextChatId) {
      latestDraftLoadId += 1;
      state.snapshot = null;
      state.voiceChatId = null;
      state.voicePhase = "idle";
      state.voiceElapsedMs = 0;
      state.voiceProvider = null;
      state.voiceProvisionalText = "";
      state.voiceFinalText = "";
      state.voiceMessage = "Ready to record a message segment.";
      state.loading = false;
      state.pendingProposal = null;
      state.pendingEditProposal = null;
      state.pendingEditCandidates = null;
      desiredText = "";
      editor.value = "";
      state.statusMessage = "Select a chat to begin a private draft.";
      render();
      return;
    }
    await loadDraft(nextChatId);
  };
  const checkBackend = async () => {
    if (!alive) return;
    if (currentHealthRequestId) registry.cancel(currentHealthRequestId);
    const requestId = createRequestId("health");
    currentHealthRequestId = requestId;
    state.backendState = "connecting";
    state.statusMessage = "Connecting to the JarvisType backend\u2026";
    render();
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "app.health.request",
      requestId,
      clientTimestamp: (/* @__PURE__ */ new Date()).toISOString(),
      activeChatId: state.activeChatId
    });
    if (!alive || currentHealthRequestId !== requestId) return;
    currentHealthRequestId = null;
    if (outcome.status === "resolved" && outcome.value.type === "app.health.response") {
      state.backendState = "ready";
      state.backendVersion = outcome.value.backendVersion;
      state.frontendVersion = outcome.value.frontendVersion;
      state.permissions = outcome.value.permissions;
      state.statusMessage = "Backend ready. Loading the active chat draft\u2026";
      render();
      await loadPhaseFourState();
      if (state.activeChatId) await loadDraft(state.activeChatId);
      else {
        state.statusMessage = "Select a chat to begin a private draft.";
        render();
      }
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      state.backendState = "unavailable";
      state.statusMessage = outcome.value.message;
      render();
    } else if (outcome.status === "timed-out") {
      state.backendState = "unavailable";
      state.statusMessage = "The backend did not respond. No draft content was sent.";
      render();
    }
  };
  const beginEditGroup = () => {
    editGroupId ??= createRequestId("edit-group");
    if (editGroupTimer) clearTimeout(editGroupTimer);
    editGroupTimer = setTimeout(() => {
      editGroupId = null;
      editGroupTimer = null;
    }, 1200);
    return editGroupId;
  };
  const drainMutations = () => {
    if (mutationDrainPromise) return mutationDrainPromise;
    if (!state.snapshot || !alive) return Promise.resolve();
    const run = (async () => {
      state.saving = true;
      render();
      try {
        while (alive && state.snapshot && desiredText !== state.snapshot.cleanText && !state.automatedBusy && !state.sending) {
          const snapshot = state.snapshot;
          const requestId = createRequestId("mutate");
          const operationId = createRequestId("manual-edit");
          const textForRequest = desiredText;
          const outcome = await performRequest({
            protocolVersion: PROTOCOL_VERSION,
            type: "draft.mutate.request",
            requestId,
            operationId,
            chatId: snapshot.chatId,
            expectedVersion: snapshot.draftVersion,
            editGroupId: beginEditGroup(),
            cleanText: textForRequest
          });
          if (!alive) return;
          if (outcome.status === "resolved" && outcome.value.type === "draft.snapshot.response") {
            applySnapshot(outcome.value.snapshot, false);
            state.statusMessage = outcome.value.outcome === "stale-version" ? "Draft changed elsewhere; reconciling your latest text safely\u2026" : "Draft saved privately.";
            if (desiredText === outcome.value.snapshot.cleanText) {
              clearDraftBackup(outcome.value.snapshot.chatId);
            }
          } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
            if (outcome.value.snapshot) applySnapshot(outcome.value.snapshot, false);
            state.statusMessage = outcome.value.message;
            break;
          } else {
            state.statusMessage = "Draft save timed out. Your text remains visible; retry before leaving.";
            break;
          }
        }
      } finally {
        state.saving = desiredText !== state.snapshot?.cleanText;
        render();
      }
    })();
    mutationDrainPromise = run;
    const clearRun = () => {
      if (mutationDrainPromise === run) mutationDrainPromise = null;
    };
    void run.then(clearRun, clearRun);
    return run;
  };
  const handleEditorInput = () => {
    desiredText = editor.value;
    if (state.pendingEditProposal || state.pendingEditCandidates) {
      state.pendingEditProposal = null;
      state.pendingEditCandidates = null;
      state.voicePhase = "error";
      state.voiceMessage = "The draft was changed manually. The pending edit proposal was discarded.";
    }
    if (state.snapshot) saveDraftBackup(state.snapshot.chatId, desiredText);
    beginEditGroup();
    state.statusMessage = "Saving the private draft\u2026";
    state.saving = true;
    render();
    void drainMutations();
  };
  function applyParagraphEdit(lineIndex, originalLine, replacement) {
    const trimmed = replacement.trim();
    if (state.pendingProposal || state.pendingEditProposal || state.pendingEditCandidates || voiceBusy() || state.automatedBusy) {
      state.voiceMessage = "Finish or reject the pending review before editing a paragraph.";
      render();
      return;
    }
    const lines = desiredText.split("\n");
    if (lines[lineIndex] !== originalLine) {
      state.voiceMessage = "That paragraph changed before your edit was saved. Nothing was changed.";
      render();
      return;
    }
    if (!trimmed && !originalLine.trim()) return;
    if (trimmed) {
      lines[lineIndex] = trimmed;
    } else {
      if (lines[lineIndex + 1]?.trim() === "") lines.splice(lineIndex, 2);
      else if (lineIndex > 0 && lines[lineIndex - 1]?.trim() === "") lines.splice(lineIndex - 1, 2);
      else lines.splice(lineIndex, 1);
    }
    const nextText = lines.join("\n");
    if (nextText === desiredText) return;
    if (nextText.length > MAX_DRAFT_CHARACTERS) {
      state.voiceMessage = "That edit would exceed the draft character limit. Nothing was changed.";
      render();
      return;
    }
    editor.value = nextText;
    handleEditorInput();
  }
  const handleUndo = async () => {
    if (!state.snapshot || state.automatedBusy || state.sending) return;
    flushParagraphPreview();
    await drainMutations();
    if (!state.snapshot.canUndo || desiredText !== state.snapshot.cleanText) return;
    state.automatedBusy = true;
    state.statusMessage = "Undoing the latest draft mutation\u2026";
    render();
    const snapshot = state.snapshot;
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "draft.undo.request",
      requestId: createRequestId("undo"),
      operationId: createRequestId("undo-operation"),
      chatId: snapshot.chatId,
      expectedVersion: snapshot.draftVersion
    });
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "draft.snapshot.response") {
      applySnapshot(outcome.value.snapshot, true);
      state.statusMessage = outcome.value.outcome === "applied" ? "Latest draft mutation undone." : "Nothing to undo.";
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      state.statusMessage = outcome.value.message;
    } else {
      state.statusMessage = "Undo timed out. The existing draft was preserved.";
    }
    render();
  };
  const handleRedo = async () => {
    if (!state.snapshot || state.automatedBusy || state.sending) return;
    flushParagraphPreview();
    await drainMutations();
    if (!state.snapshot.canRedo || desiredText !== state.snapshot.cleanText) return;
    state.automatedBusy = true;
    state.statusMessage = "Redoing the latest undone draft mutation\u2026";
    render();
    const snapshot = state.snapshot;
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "draft.redo.request",
      requestId: createRequestId("redo"),
      operationId: createRequestId("redo-operation"),
      chatId: snapshot.chatId,
      expectedVersion: snapshot.draftVersion
    });
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "draft.snapshot.response") {
      applySnapshot(outcome.value.snapshot, true);
      state.statusMessage = outcome.value.outcome === "applied" ? "Latest undone draft mutation redone." : "Nothing to redo.";
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      state.statusMessage = outcome.value.message;
    } else {
      state.statusMessage = "Redo timed out. The existing draft was preserved.";
    }
    render();
  };
  const clearRecordingTimers = () => {
    if (recordingTimer) clearInterval(recordingTimer);
    if (recordingDeadline) clearTimeout(recordingDeadline);
    recordingTimer = null;
    recordingDeadline = null;
  };
  const clearRecordingDeadline = () => {
    if (recordingDeadline) clearTimeout(recordingDeadline);
    recordingDeadline = null;
  };
  const cancelActiveRecording = (message) => {
    const recording = activeRecording;
    if (!recording) return;
    activeRecording = null;
    clearRecordingTimers();
    recording.session.cancel();
    state.voicePhase = "idle";
    state.voiceProvisionalText = "";
    state.voiceMessage = message;
    render();
  };
  const commitRecordingTranscript = async (rawTranscript, operationId, quotationBoundaryHint) => {
    const snapshot = state.snapshot;
    const requestTransitionId = chatTransitionId;
    if (!snapshot || ctx.getActiveChat().chatId !== snapshot.chatId) {
      state.voicePhase = "error";
      state.voiceMessage = "The active chat changed before the transcript could be appended. No text was committed.";
      render();
      return;
    }
    const requestId = createRequestId("transcript-normalize");
    activeNormalizationRequestId = requestId;
    activeNormalizationMode = "message";
    const pending = performNormalizationRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "transcript.normalize.request",
      requestId,
      operationId,
      chatId: snapshot.chatId,
      expectedVersion: snapshot.draftVersion,
      rawTranscript,
      ...quotationBoundaryHint ? { quotationBoundaryHint } : {}
    });
    render();
    const outcome = await pending;
    if (activeNormalizationRequestId === requestId) {
      activeNormalizationRequestId = null;
      activeNormalizationMode = null;
    }
    if (!alive) return;
    if (outcome.status === "cancelled") return;
    if (requestTransitionId !== chatTransitionId || state.activeChatId !== snapshot.chatId || state.snapshot?.chatId !== snapshot.chatId) {
      state.voicePhase = "error";
      state.voiceMessage = "The active chat changed before normalization completed. The proposal was discarded.";
      render();
      return;
    }
    if (outcome.status === "resolved" && outcome.value.type === "transcript.normalization.response") {
      if (outcome.value.outcome === "review") {
        state.pendingProposal = outcome.value.proposal;
        state.voicePhase = "review";
        state.voiceMessage = "Review the raw and normalized transcript before committing this segment.";
        render();
        return;
      }
      if (!outcome.value.snapshot) return;
      applySnapshot(outcome.value.snapshot, true);
      const committed = outcome.value.snapshot.recordingSegments.some(
        (segment) => segment.id === operationId
      );
      state.voicePhase = committed ? "idle" : "error";
      state.voiceMessage = committed ? "Normalized transcript appended; the original remains in the segment audit record." : "The final transcript was not appended. The existing draft was preserved.";
      if (outcome.value.glossaryLearned?.length) void loadPhaseFourState();
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      if (outcome.value.snapshot) applySnapshot(outcome.value.snapshot, true);
      state.voicePhase = "error";
      state.voiceMessage = outcome.value.message;
    } else {
      state.voicePhase = "error";
      state.voiceMessage = "Transcript commit timed out. Reload this chat\u2019s draft before recording again.";
    }
    render();
  };
  const interpretEditTranscript = async (instructionTranscript, operationId) => {
    const snapshot = state.snapshot;
    const requestTransitionId = chatTransitionId;
    if (!snapshot || ctx.getActiveChat().chatId !== snapshot.chatId) {
      state.voicePhase = "error";
      state.voiceMessage = "The active chat changed. The edit instruction was discarded.";
      render();
      return;
    }
    const requestId = createRequestId("edit-interpret");
    activeNormalizationRequestId = requestId;
    activeNormalizationMode = "edit";
    const pending = performNormalizationRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "edit.interpret.request",
      requestId,
      operationId,
      chatId: snapshot.chatId,
      expectedVersion: snapshot.draftVersion,
      instructionTranscript
    });
    render();
    const outcome = await pending;
    if (activeNormalizationRequestId === requestId) {
      activeNormalizationRequestId = null;
      activeNormalizationMode = null;
    }
    if (!alive) return;
    if (outcome.status === "cancelled") return;
    if (requestTransitionId !== chatTransitionId || state.activeChatId !== snapshot.chatId || state.snapshot?.chatId !== snapshot.chatId) {
      state.voicePhase = "error";
      state.voiceMessage = "The active chat changed. The edit proposal was discarded.";
      render();
      return;
    }
    if (outcome.status === "resolved" && outcome.value.type === "edit.proposal.response") {
      state.pendingEditProposal = outcome.value.proposal;
      state.voicePhase = "review";
      state.voiceMessage = "Review the interpreted operations and complete proposed draft.";
    } else if (outcome.status === "resolved" && outcome.value.type === "edit.candidates.response") {
      state.pendingEditCandidates = outcome.value.candidateSet;
      state.voicePhase = "review";
      state.voiceMessage = "More than one target matches. Choose the intended paragraph.";
    } else {
      state.voicePhase = "error";
      state.voiceMessage = outcome.status === "resolved" && outcome.value.type === "app.error" ? outcome.value.message : "Edit interpretation timed out. The draft was not changed.";
    }
    render();
  };
  const acceptEditProposal = async () => {
    flushParagraphPreview();
    await drainMutations();
    const proposal = state.pendingEditProposal;
    if (!proposal || state.automatedBusy) return;
    if (!state.snapshot || ctx.getActiveChat().chatId !== proposal.chatId || desiredText !== state.snapshot.cleanText || proposal.chatId !== state.snapshot.chatId || proposal.expectedVersion !== state.snapshot.draftVersion) {
      state.pendingEditProposal = null;
      state.voicePhase = "error";
      state.voiceMessage = "The draft changed after this proposal was created. The stale proposal was discarded.";
      render();
      return;
    }
    state.automatedBusy = true;
    state.voiceMessage = "Applying the approved edit atomically\u2026";
    render();
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "edit.confirm.request",
      requestId: createRequestId("edit-confirm"),
      operationId: proposal.operationId,
      chatId: proposal.chatId,
      expectedVersion: proposal.expectedVersion
    });
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "edit.proposal.response" && outcome.value.snapshot) {
      applySnapshot(outcome.value.snapshot, true);
      state.pendingEditProposal = null;
      state.voicePhase = "idle";
      state.voiceMessage = "Approved edit applied. You can undo it as one change.";
      if (outcome.value.glossaryLearned?.length) {
        const learnedNames = outcome.value.glossaryLearned.map((entry) => entry.canonical).join(", ");
        await loadPhaseFourState();
        state.phaseFourMessage = `Learned ${learnedNames} from the approved edit spelling. The glossary change is undoable.`;
      }
    } else {
      if (outcome.status === "resolved" && outcome.value.type === "app.error") {
        if (outcome.value.snapshot) applySnapshot(outcome.value.snapshot, true);
        state.pendingEditProposal = null;
      }
      state.voicePhase = "error";
      state.voiceMessage = outcome.status === "resolved" && outcome.value.type === "app.error" ? outcome.value.message : "Edit confirmation timed out. The draft was not changed.";
    }
    render();
  };
  const rejectEditProposal = () => {
    state.pendingEditProposal = null;
    state.voicePhase = "idle";
    state.voiceMessage = "Edit proposal rejected. The draft was not changed.";
    render();
  };
  const selectEditCandidate = async (candidateId) => {
    const candidateSet = state.pendingEditCandidates;
    if (!candidateSet || state.automatedBusy) return;
    state.automatedBusy = true;
    state.voiceMessage = "Resolving the selected target\u2026";
    render();
    const buildRequest = (requestId) => ({
      protocolVersion: PROTOCOL_VERSION,
      type: "edit.candidate.select.request",
      requestId,
      operationId: candidateSet.operationId,
      chatId: candidateSet.chatId,
      expectedVersion: candidateSet.expectedVersion,
      candidateId
    });
    let outcome = await performRequest(buildRequest(createRequestId("edit-candidate-select")));
    if (outcome.status === "timed-out" && alive) {
      state.voiceMessage = "Target selection is taking longer than expected. Retrying once\u2026";
      render();
      outcome = await performRequest(buildRequest(createRequestId("edit-candidate-select-retry")));
    }
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "edit.proposal.response") {
      state.pendingEditCandidates = null;
      state.pendingEditProposal = outcome.value.proposal;
      state.voicePhase = "review";
      state.voiceMessage = "Target selected. Review the complete proposed edit before approval.";
    } else {
      state.voicePhase = "error";
      state.voiceMessage = outcome.status === "resolved" && outcome.value.type === "app.error" ? outcome.value.message : "Target selection timed out. The draft was not changed.";
    }
    render();
  };
  const cancelEditCandidateSelection = () => {
    state.pendingEditCandidates = null;
    state.voicePhase = "idle";
    state.voiceMessage = "Target selection cancelled. The draft was not changed.";
    render();
  };
  const acceptNormalizationProposal = async () => {
    const proposal = state.pendingProposal;
    if (!proposal || state.automatedBusy) return;
    state.automatedBusy = true;
    state.voiceMessage = "Committing the reviewed transcript\u2026";
    render();
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "transcript.confirm.request",
      requestId: createRequestId("transcript-confirm"),
      operationId: proposal.operationId,
      chatId: proposal.chatId,
      expectedVersion: proposal.expectedVersion
    });
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "transcript.normalization.response" && outcome.value.snapshot) {
      applySnapshot(outcome.value.snapshot, true);
      state.pendingProposal = null;
      state.voicePhase = "idle";
      state.voiceMessage = "Reviewed transcript appended to the draft.";
      if (outcome.value.glossaryLearned?.length) {
        const learnedNames = outcome.value.glossaryLearned.map((entry) => entry.canonical).join(", ");
        await loadPhaseFourState();
        state.phaseFourMessage = `Learned ${learnedNames} from confirmed spelling. The glossary change is undoable.`;
      }
    } else {
      state.voicePhase = "error";
      state.voiceMessage = outcome.status === "resolved" && outcome.value.type === "app.error" ? outcome.value.message : "Transcript confirmation timed out. Nothing was appended.";
    }
    render();
  };
  const rejectNormalizationProposal = () => {
    state.pendingProposal = null;
    state.voicePhase = "idle";
    state.voiceMessage = "Normalized transcript rejected. Nothing was appended or learned.";
    render();
  };
  const applyPhaseFourResponse = (response) => {
    state.settings = response.settings;
    state.normalizationConnections = response.connections;
    state.decisionConnections = response.decisionConnections;
    state.glossary = response.glossary;
    state.canUndoGlossary = response.canUndoGlossary;
    state.decisionModelAvailable = response.decisionModelAvailable;
    state.phaseFourMessage = response.notice ?? "Context and glossary settings ready.";
  };
  const saveSettings = async () => {
    const contextMessageCount = Math.min(
      20,
      Math.max(0, Number.parseInt(contextCountInput.value, 10) || 0)
    );
    const referenceCacheLimit = Math.min(
      200,
      Math.max(0, Number.parseInt(referenceCacheLimitInput.value, 10) || 0)
    );
    const referenceAdmissionOccurrences = Math.min(
      5,
      Math.max(1, Number.parseInt(referenceAdmissionOccurrencesInput.value, 10) || 1)
    );
    const grammarRepairMode = grammarRepairSelect.value === "always" ? "always" : grammarRepairSelect.value === "when_needed" ? "when_needed" : "off";
    state.settings.contextMessageCount = contextMessageCount;
    state.settings.referenceCacheLimit = referenceCacheLimit;
    state.settings.referenceAdmissionOccurrences = referenceAdmissionOccurrences;
    state.settings.contextualNormalizationEnabled = contextualToggle.checked;
    state.settings.grammarRepairMode = grammarRepairMode;
    state.settings.debugLoggingEnabled = debugEnabledToggle.checked;
    state.settings.normalizationModelOverride = normalizationModelPicker.getValue().trim();
    state.settings.normalizationModelTimeoutSeconds = Math.max(MIN_NORMALIZATION_MODEL_TIMEOUT_SECONDS, Math.min(MAX_NORMALIZATION_MODEL_TIMEOUT_SECONDS, Number.parseInt(normalizationTimeoutInput.value, 10) || DEFAULT_NORMALIZATION_MODEL_TIMEOUT_SECONDS));
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "phase4.settings.update.request",
      requestId: createRequestId("settings-update"),
      settings: {
        contextMessageCount,
        referenceCacheLimit,
        referenceAdmissionOccurrences,
        contextualNormalizationEnabled: contextualToggle.checked,
        grammarRepairMode,
        glossaryDefaultScope: state.settings.glossaryDefaultScope ?? "local",
        decisionConnectionId: state.settings.decisionConnectionId ?? null,
        normalizationConnectionId: state.settings.normalizationConnectionId,
        normalizationModelOverride: state.settings.normalizationModelOverride,
        normalizationModelTimeoutSeconds: state.settings.normalizationModelTimeoutSeconds,
        debugLoggingEnabled: debugEnabledToggle.checked
      },
      chatId: state.activeChatId ?? void 0
    });
    if (outcome.status === "resolved" && outcome.value.type === "phase4.state.response") {
      applyPhaseFourResponse(outcome.value);
      state.phaseFourMessage = "Settings saved.";
    } else state.phaseFourMessage = "Settings were not saved. Try again.";
    render();
  };
  let settingsSaveTimer = null;
  const scheduleSettingsSave = (delay = 0) => {
    if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      settingsSaveTimer = null;
      void saveSettings();
    }, delay);
  };
  const handleContextCountInput = () => scheduleSettingsSave(600);
  const handleReferenceCacheLimitInput = () => scheduleSettingsSave(600);
  const handleReferenceAdmissionOccurrencesInput = () => scheduleSettingsSave(600);
  const handleNormalizationTimeoutInput = () => scheduleSettingsSave(600);
  const handleSettingToggleChange = () => scheduleSettingsSave(0);
  const refreshDebugLog = async (clear = false) => {
    if (state.settings.debugLoggingEnabled !== true) {
      debugStatus.textContent = "Enable debug logging first.";
      return;
    }
    debugStatus.textContent = clear ? "Clearing the debug log\u2026" : "Loading the debug log\u2026";
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "debug.log.request",
      requestId: createRequestId("debug-log"),
      ...clear ? { clear: true } : {}
    });
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "debug.log.response") {
      debugOutput.value = outcome.value.entries.join("\n");
      debugStatus.textContent = clear ? "Debug log cleared." : `${outcome.value.entries.length} log lines loaded. Review and copy them.`;
    } else {
      debugStatus.textContent = "The debug log request failed or timed out.";
    }
  };
  const copyDebugLog = async () => {
    if (!debugOutput.value) {
      await refreshDebugLog();
      if (!debugOutput.value) return;
    }
    if (!alive) return;
    try {
      await navigator.clipboard.writeText(debugOutput.value);
      debugStatus.textContent = "Debug log copied to the clipboard.";
    } catch {
      debugOutput.focus();
      debugOutput.select();
      debugStatus.textContent = "Clipboard access is unavailable. The log is selected; copy it manually.";
    }
  };
  const saveGlossaryEntry = async (surface = "drawer") => {
    const canonicalInput = surface === "floating" ? floatingGlossaryCanonicalInput : glossaryCanonicalInput;
    const variantsInput = surface === "floating" ? floatingGlossaryVariantsInput : glossaryVariantsInput;
    const forbiddenInput = surface === "floating" ? floatingGlossaryForbiddenInput : glossaryForbiddenInput;
    const hintInput = surface === "floating" ? floatingGlossaryHintInput : glossaryHintInput;
    const editingEntry = editingGlossaryEntryId ? state.glossary.find((entry) => entry.id === editingGlossaryEntryId) : void 0;
    const canonical = canonicalInput.value.trim();
    if (!canonical) {
      state.phaseFourMessage = "Enter a canonical spelling before saving.";
      render();
      return;
    }
    const variants = variantsInput.value.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 20);
    const forbidden = forbiddenInput.value.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 20);
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "glossary.upsert.request",
      requestId: createRequestId("glossary-upsert"),
      ...editingGlossaryEntryId ? { entryId: editingGlossaryEntryId } : {},
      canonical,
      variants,
      forbidden,
      hint: hintInput.value.trim(),
      scope: !state.activeChatId || (surface === "floating" ? floatingGlossaryGlobalInput : glossaryGlobalInput).checked ? editingEntry && !state.activeChatId ? editingEntry.scope ?? "global" : "global" : "local",
      chatId: state.activeChatId ?? editingEntry?.chatId
    });
    if (outcome.status === "resolved" && outcome.value.type === "phase4.state.response") {
      applyPhaseFourResponse(outcome.value);
      clearGlossaryForm();
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error")
      state.phaseFourMessage = outcome.value.message;
    else state.phaseFourMessage = "Glossary entry was not saved. Try again.";
    render();
  };
  const clearGlossaryForm = () => {
    editingGlossaryEntryId = void 0;
    glossaryCanonicalInput.value = "";
    glossaryVariantsInput.value = "";
    glossaryForbiddenInput.value = "";
    glossaryHintInput.value = "";
    floatingGlossaryCanonicalInput.value = "";
    floatingGlossaryVariantsInput.value = "";
    floatingGlossaryForbiddenInput.value = "";
    floatingGlossaryHintInput.value = "";
    const useGlobal = !state.activeChatId || (state.settings.glossaryDefaultScope ?? "local") === "global";
    glossaryGlobalInput.checked = useGlobal;
    floatingGlossaryGlobalInput.checked = useGlobal;
  };
  const handleGlossaryListClick = async (event) => {
    const button = event.target?.closest(
      "[data-glossary-action]"
    );
    if (!button) return;
    const entry = state.glossary.find((item) => item.id === button.dataset.entryId);
    if (!entry) return;
    if (button.dataset.glossaryAction === "toggle-global") {
      const global = button.checked;
      const outcome2 = await performRequest({
        protocolVersion: PROTOCOL_VERSION,
        type: "glossary.upsert.request",
        requestId: createRequestId("glossary-scope"),
        entryId: entry.id,
        canonical: entry.canonical,
        variants: entry.variants,
        forbidden: entry.forbidden ?? [],
        hint: entry.hint,
        scope: global ? "global" : "local",
        chatId: state.activeChatId ?? void 0
      });
      if (outcome2.status === "resolved" && outcome2.value.type === "phase4.state.response")
        applyPhaseFourResponse(outcome2.value);
      else state.phaseFourMessage = "Glossary scope was not changed. Try again.";
      render();
      return;
    }
    if (button.dataset.glossaryAction === "edit") {
      editingGlossaryEntryId = entry.id;
      glossaryCanonicalInput.value = entry.canonical;
      glossaryVariantsInput.value = entry.variants.join(", ");
      glossaryForbiddenInput.value = (entry.forbidden ?? []).join(", ");
      glossaryHintInput.value = entry.hint;
      floatingGlossaryCanonicalInput.value = entry.canonical;
      floatingGlossaryVariantsInput.value = entry.variants.join(", ");
      floatingGlossaryForbiddenInput.value = (entry.forbidden ?? []).join(", ");
      floatingGlossaryHintInput.value = entry.hint;
      const isGlobal = (entry.scope ?? "global") === "global";
      glossaryGlobalInput.checked = isGlobal;
      floatingGlossaryGlobalInput.checked = isGlobal;
      render();
      return;
    }
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "glossary.delete.request",
      requestId: createRequestId("glossary-delete"),
      entryId: entry.id,
      chatId: state.activeChatId ?? void 0
    });
    if (outcome.status === "resolved" && outcome.value.type === "phase4.state.response")
      applyPhaseFourResponse(outcome.value);
    render();
  };
  const undoGlossary = async () => {
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "glossary.undo.request",
      requestId: createRequestId("glossary-undo"),
      chatId: state.activeChatId ?? void 0
    });
    if (outcome.status === "resolved" && outcome.value.type === "phase4.state.response")
      applyPhaseFourResponse(outcome.value);
    render();
  };
  const finishRecording = async (runId, transcript) => {
    const recording = activeRecording;
    if (!recording || recording.runId !== runId) return;
    activeRecording = null;
    clearRecordingDeadline();
    const elapsedMs = Math.max(0, Date.now() - recordingStartedAt);
    lastRecordingByChat.set(recording.chatId, {
      text: transcript.text,
      provider: transcript.provider,
      elapsedMs
    });
    if (state.activeChatId !== recording.chatId) {
      clearRecordingTimers();
      if (alive) render();
      return;
    }
    state.voiceElapsedMs = elapsedMs;
    state.voiceProvisionalText = "";
    state.voiceFinalText = transcript.text;
    state.voiceProvider = transcript.provider;
    state.voiceChatId = recording.chatId;
    if (transcript.text.trim().length === 0) {
      state.voicePhase = "error";
      state.voiceMessage = "No usable speech was recognized. Nothing was appended.";
      clearRecordingTimers();
      render();
      return;
    }
    state.voicePhase = "committing";
    state.voiceMessage = recording.mode === "edit" ? "Transcription complete. Interpreting the edit as structured operations\u2026" : "Transcription complete. Applying bounded context, punctuation, spelling, and glossary rules\u2026";
    render();
    try {
      if (recording.mode === "edit")
        await interpretEditTranscript(transcript.text, recording.operationId);
      else
        await commitRecordingTranscript(
          transcript.text,
          recording.operationId,
          recording.quotationBoundaryHint ?? void 0
        );
    } finally {
      state.voiceElapsedMs = Math.max(0, Date.now() - recordingStartedAt);
      clearRecordingTimers();
      if (alive) render();
    }
  };
  const failRecording = (runId, error) => {
    if (activeRecording?.runId !== runId) return;
    activeRecording = null;
    clearRecordingTimers();
    state.voiceProvisionalText = "";
    state.voicePhase = "error";
    state.voiceMessage = describeRecordingError(error);
    render();
  };
  const stopActiveRecording = () => {
    const recording = activeRecording;
    if (!recording || state.voicePhase === "processing") return;
    state.voicePhase = "processing";
    state.voiceMessage = "Recording stopped. Waiting for the authoritative transcript\u2026";
    render();
    void recording.session.stop().catch(() => {
    });
  };
  const startRecording = (mode) => {
    const stt = ctx.stt;
    const snapshot = state.snapshot;
    if (!stt || !hasNativeStt() || !snapshot) return;
    const runId = createRequestId("recording-run");
    const operationId = createRequestId("recording-segment");
    const finalSegments = [];
    try {
      const session = stt.start({
        continuous: true,
        interimResults: true,
        onStatus: (status) => {
          if (activeRecording?.runId !== runId) return;
          if (status.phase === "listening") {
            if (state.voicePhase === "starting")
              state.voiceMessage = "Preparing\u2026 wait for \u201CRecording now\u201D.";
          } else if (status.phase === "processing") {
            state.voicePhase = "processing";
            state.voiceMessage = "Transcribing the completed recording\u2026";
          } else {
            state.voiceMessage = "Preparing the configured speech-to-text provider\u2026";
          }
          render();
        },
        onResult: (result) => {
          const current = activeRecording;
          if (!current || current.runId !== runId) return;
          if (result.isFinal) {
            if (result.text) finalSegments.push(result.text);
            current.interimText = "";
          } else {
            current.interimText = result.text;
          }
          const streamedTranscript = joinTranscriptUpdates(finalSegments, current.interimText);
          current.quotationBoundaryHint = detectQuotationBoundaryHint(streamedTranscript) ?? current.quotationBoundaryHint;
          state.voiceProvisionalText = streamedTranscript;
          render();
        }
      });
      activeRecording = {
        chatId: snapshot.chatId,
        runId,
        operationId,
        session,
        finalSegments,
        interimText: "",
        quotationBoundaryHint: null,
        mode
      };
      const startedAt = Date.now();
      recordingStartedAt = startedAt;
      state.voicePhase = "starting";
      state.voiceElapsedMs = 0;
      state.voiceProvider = session.provider;
      state.voiceProvisionalText = "";
      state.voiceMessage = mode === "edit" ? "Preparing the edit instruction\u2026" : "Preparing\u2026";
      recordingTimer = setInterval(() => {
        if (recordingStartedAt !== startedAt) return;
        state.voiceElapsedMs = Date.now() - startedAt;
        render();
      }, 250);
      recordingDeadline = setTimeout(() => {
        if (activeRecording?.runId !== runId) return;
        state.voiceMessage = "Five-minute recording limit reached. Finalizing\u2026";
        stopActiveRecording();
      }, MAX_RECORDING_DURATION_MS);
      void session.ready.then(() => {
        if (activeRecording?.runId !== runId || state.voicePhase === "processing") return;
        state.voicePhase = "recording";
        state.voiceMessage = "Recording now. Speak naturally, then select Stop Recording.";
        render();
      }).catch((error) => failRecording(runId, error));
      void session.result.then((transcript) => finishRecording(runId, transcript)).catch((error) => failRecording(runId, error));
      render();
    } catch (error) {
      failRecording(runId, error);
      if (!activeRecording) {
        state.voicePhase = "error";
        state.voiceMessage = describeRecordingError(error);
        render();
      }
    }
  };
  const requestRecordingPermissions = async () => {
    const required = ["media", "chats", "generation"];
    const missing = required.filter((permission) => !state.permissions.granted.includes(permission));
    if (!missing.length) return true;
    try {
      const granted = await ctx.permissions.request(missing, {
        reason: "Record through Lumiverse speech-to-text, read bounded chat context, and normalize the transcript through your configured Lumiverse generation connection."
      });
      state.permissions = sanitizeGrantedPermissions(granted);
      const ready = required.every((permission) => granted.includes(permission));
      state.voiceMessage = ready ? "Recording and normalization permissions are ready. Select Record again to begin." : "Required recording or normalization permission was not granted. No recording started.";
      render();
      return ready;
    } catch {
      state.voiceMessage = "Required recording or normalization permission was not granted. No recording started.";
      render();
      return false;
    }
  };
  const handleRecording = async (mode) => {
    flushParagraphPreview();
    if (state.voicePhase === "starting" || state.voicePhase === "recording") {
      if (activeRecording?.mode === mode) stopActiveRecording();
      return;
    }
    if (voiceBusy() || !state.snapshot || state.saving || state.activeChatId !== state.snapshot.chatId)
      return;
    const missingPermission = ["media", "chats", "generation"].some(
      (permission) => !state.permissions.granted.includes(permission)
    );
    if (missingPermission) {
      await requestRecordingPermissions();
      return;
    }
    startRecording(mode);
  };
  const handleUndoRecording = async () => {
    const snapshot = state.snapshot;
    if (!snapshot?.canUndoRecording || voiceBusy() || state.saving) return;
    state.automatedBusy = true;
    state.voiceMessage = "Removing the most recently appended recording segment\u2026";
    render();
    const outcome = await performRequest({
      protocolVersion: PROTOCOL_VERSION,
      type: "draft.recording.undo.request",
      requestId: createRequestId("recording-undo"),
      operationId: createRequestId("recording-undo-operation"),
      chatId: snapshot.chatId,
      expectedVersion: snapshot.draftVersion
    });
    state.automatedBusy = false;
    if (!alive) return;
    if (outcome.status === "resolved" && outcome.value.type === "draft.snapshot.response") {
      applySnapshot(outcome.value.snapshot, true);
      state.voiceMessage = outcome.value.outcome === "applied" ? "Last recording segment removed; older content was preserved." : "The last recording can no longer be removed as one unchanged segment.";
    } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
      state.voiceMessage = outcome.value.message;
    } else {
      state.voiceMessage = "Recording undo timed out. The existing draft was preserved.";
    }
    render();
  };
  const requestSendPermissions = async () => {
    const required = ["chats", "chat_mutation", "generation"];
    const missing = required.filter((permission) => !state.permissions.granted.includes(permission));
    if (missing.length === 0) return true;
    try {
      const granted = await ctx.permissions.request(missing, {
        reason: "Verify the owning chat, add the draft as one user message, and start the normal Lumiverse response."
      });
      state.permissions = sanitizeGrantedPermissions(granted);
      return required.every((permission) => granted.includes(permission));
    } catch {
      state.statusMessage = "Send permissions were not granted. The draft remains private and unchanged.";
      return false;
    }
  };
  const handleSend = async () => {
    if (sendFlowActive || !state.snapshot) return;
    flushParagraphPreview();
    sendFlowActive = true;
    state.sending = true;
    state.statusMessage = "Preparing the draft to send\u2026";
    render();
    try {
      await drainMutations();
      const snapshot = state.snapshot;
      const currentChatId = ctx.getActiveChat().chatId;
      state.activeChatId = currentChatId;
      if (!snapshot || desiredText !== snapshot.cleanText || snapshot.cleanText.trim().length === 0) {
        state.statusMessage = "Wait for the draft to finish saving before sending.";
        return;
      }
      if (!currentChatId || currentChatId !== snapshot.chatId) {
        state.statusMessage = "Return to the draft\u2019s owning chat before sending.";
        return;
      }
      if (!await requestSendPermissions()) return;
      state.statusMessage = "Sending the clean draft\u2026";
      render();
      const operationId = createRequestId("send-operation");
      const outcome = await performRequest(
        {
          protocolVersion: PROTOCOL_VERSION,
          type: "draft.send.request",
          requestId: createRequestId("send"),
          operationId,
          chatId: snapshot.chatId,
          expectedVersion: snapshot.draftVersion
        },
        true
      );
      if (!alive) return;
      if (outcome.status === "resolved" && outcome.value.type === "draft.send.response") {
        applySnapshot(outcome.value.snapshot, true);
        state.sendOutcomeUnknown = false;
        state.statusMessage = outcome.value.generationIdPresent ? "Draft sent once and normal response generation started." : "Draft sent once. Lumiverse did not return a generation identifier.";
        closeFloatingComposer();
      } else if (outcome.status === "resolved" && outcome.value.type === "app.error") {
        if (outcome.value.snapshot) applySnapshot(outcome.value.snapshot, true);
        state.sendOutcomeUnknown = false;
        state.statusMessage = outcome.value.message;
      } else {
        state.sendOutcomeUnknown = true;
        state.statusMessage = "Send confirmation timed out. Checking the persisted draft before allowing retry\u2026";
        render();
        await loadDraft(snapshot.chatId);
      }
    } finally {
      state.sending = false;
      sendFlowActive = false;
      render();
    }
  };
  const removeBackendListener = ctx.onBackendMessage((payload) => {
    if (!alive || !isBackendResponse(payload)) return;
    if (!registry.resolve(payload.requestId, payload) && !normalizationRegistry.resolve(payload.requestId, payload)) {
      sendRegistry.resolve(payload.requestId, payload);
    }
  });
  disposers.push(removeBackendListener);
  const refreshFromHost = () => void refreshHostState();
  const handlePermissionChange = () => {
    if (activeRecording) {
      cancelActiveRecording("Recording cancelled because permissions changed.");
    }
    void refreshHostState();
  };
  const handleChatSwitch = () => {
    flushParagraphPreview();
    cancelActiveRecording("Recording cancelled because the active chat changed.");
    if (state.pendingProposal) rejectNormalizationProposal();
    state.pendingEditProposal = null;
    state.pendingEditCandidates = null;
    void refreshHostState();
  };
  let floatingLaunchReturnTarget = null;
  const openFloatingComposer = () => {
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && !floatingWidget.root.contains(activeElement)) {
      floatingLaunchReturnTarget = activeElement;
    }
    resizeAndClampFloatingWidget();
    floatingWidget.setVisible(true);
    scheduleFloatingContentFit();
    void refreshHostState().finally(scheduleFloatingContentFit);
    window.setTimeout(() => editor.focus(), 0);
  };
  function closeFloatingComposer() {
    flushParagraphPreview();
    if (activeRecording) {
      cancelActiveRecording("Recording cancelled because the floating composer was closed.");
    }
    floatingWidget.setVisible(false);
    const returnTarget = floatingLaunchReturnTarget;
    floatingLaunchReturnTarget = null;
    window.setTimeout(() => {
      if (returnTarget?.isConnected) returnTarget.focus();
      else composerLauncher.focus();
    }, 0);
  }
  disposers.push(ctx.events.on("PERMISSION_CHANGED", handlePermissionChange));
  disposers.push(ctx.events.on("CHAT_SWITCHED", handleChatSwitch));
  disposers.push(
    ctx.ui.events.onDrawerChange((drawer) => {
      if (activeRecording && !floatingWidget.isVisible() && (!drawer.open || drawer.tabId !== tab.tabId)) {
        cancelActiveRecording("Recording cancelled because JarvisType was closed.");
      }
    })
  );
  disposers.push(tab.onActivate(refreshFromHost));
  disposers.push(inputAction.onClick(openFloatingComposer));
  const handleVisibility = () => {
    if (document.visibilityState === "visible") void refreshHostState();
  };
  const handlePageHide = () => cancelActiveRecording("Recording cancelled because the page is closing.");
  const handleFocus = () => void refreshHostState();
  const handleRetry = () => void checkBackend();
  const handleSwitchDraft = () => {
    if (state.activeChatId) void loadDraft(state.activeChatId);
  };
  const handleHistoryToggle = () => {
    state.historyExpanded = !state.historyExpanded;
    render();
  };
  const handleUndoClick = () => void (state.snapshot?.canUndoRecording ? handleUndoRecording() : handleUndo());
  const handleRedoClick = () => void handleRedo();
  const cancelNormalization = () => {
    const requestId = activeNormalizationRequestId;
    if (!requestId) return;
    const mode = activeNormalizationMode;
    activeNormalizationRequestId = null;
    activeNormalizationMode = null;
    if (normalizationRegistry.cancel(requestId)) sendCancellation(requestId);
    state.voicePhase = "idle";
    state.voiceProvisionalText = "";
    state.voiceMessage = mode === "edit" ? "Edit interpretation cancelled. The draft was not changed." : "Normalization cancelled. No transcript was appended.";
    render();
  };
  const handleRecordClick = () => {
    if (activeNormalizationMode === "message") cancelNormalization();
    else void handleRecording("message");
  };
  const handleRecordEditClick = () => {
    if (activeNormalizationMode === "edit") cancelNormalization();
    else void handleRecording("edit");
  };
  const handleCancelRecordingClick = () => {
    if (activeNormalizationMode === "message") cancelNormalization();
    else cancelActiveRecording("Recording cancelled. No transcript was appended.");
  };
  const handleCancelEditRecordingClick = () => {
    if (activeNormalizationMode === "edit") cancelNormalization();
    else cancelActiveRecording("Edit recording cancelled. The draft was not changed.");
  };
  const handleSendClick = () => void handleSend();
  const handleAcceptProposalClick = () => void acceptNormalizationProposal();
  const handleRejectProposalClick = () => rejectNormalizationProposal();
  const handleAcceptEditClick = () => void acceptEditProposal();
  const handleRejectEditClick = () => rejectEditProposal();
  const handleEditCandidateClick = (event) => {
    const button = event.target?.closest(
      "[data-edit-candidate-id]"
    );
    if (button?.dataset.editCandidateId) void selectEditCandidate(button.dataset.editCandidateId);
  };
  const handleCancelEditCandidatesClick = () => cancelEditCandidateSelection();
  const handleGrammarRepairModeChange = () => {
    state.settings.grammarRepairMode = grammarRepairSelect.value === "always" ? "always" : grammarRepairSelect.value === "when_needed" ? "when_needed" : "off";
    render();
    scheduleSettingsSave(0);
  };
  const handleDebugEnabledChange = () => {
    state.settings.debugLoggingEnabled = debugEnabledToggle.checked;
    scheduleSettingsSave(0);
  };
  const handleDebugRefreshClick = () => void refreshDebugLog();
  const handleDebugCopyClick = () => void copyDebugLog();
  const handleDebugClearClick = () => void refreshDebugLog(true);
  const handleNormalizationConnectionChange = () => {
    state.settings.normalizationConnectionId = normalizationConnectionSelect.value || null;
    state.settings.normalizationModelOverride = "";
    render();
    normalizationModelPicker.refresh();
    scheduleSettingsSave(0);
  };
  const handleDecisionConnectionChange = () => {
    state.settings.decisionConnectionId = decisionConnectionSelect.value || null;
    scheduleSettingsSave(0);
  };
  const handleGlossaryDefaultScopeChange = (event) => {
    const select = event.currentTarget;
    state.settings.glossaryDefaultScope = select.value === "global" ? "global" : "local";
    glossaryDefaultScopeSelect.value = state.settings.glossaryDefaultScope;
    floatingGlossaryDefaultScopeSelect.value = state.settings.glossaryDefaultScope;
    if (!editingGlossaryEntryId) {
      const global = state.settings.glossaryDefaultScope === "global";
      glossaryGlobalInput.checked = global;
      floatingGlossaryGlobalInput.checked = global;
    }
    scheduleSettingsSave(0);
  };
  const handleSaveGlossaryClick = () => void saveGlossaryEntry("drawer");
  const handleFloatingSaveGlossaryClick = () => void saveGlossaryEntry("floating");
  const handleCancelGlossaryClick = () => {
    clearGlossaryForm();
    render();
  };
  const handleUndoGlossaryClick = () => void undoGlossary();
  const handleGlossarySearchInput = () => {
    drawerGlossaryQuery = glossarySearchInput.value;
    render();
  };
  const handleFloatingGlossarySearchInput = () => {
    floatingGlossaryQuery = floatingGlossarySearchInput.value;
    render();
  };
  const handleOpenFloating = () => openFloatingComposer();
  const handleCloseFloating = () => closeFloatingComposer();
  const handleCommandToggle = () => {
    const expanded = floatingCommandButton.getAttribute("aria-expanded") === "true";
    floatingCommandButton.setAttribute("aria-expanded", String(!expanded));
    floatingCommandPanel.hidden = expanded;
  };
  const commandOpenBeforeSearch = /* @__PURE__ */ new Map();
  const handleCommandSearch = () => {
    const query = floatingCommandSearch.value.trim().toLocaleLowerCase();
    for (const item of floatingCommandPanel.querySelectorAll("[data-command-item]")) {
      const category = item.closest("[data-command-group]")?.querySelector("summary")?.textContent?.toLocaleLowerCase() ?? "";
      item.hidden = !!query && !category.includes(query) && !item.textContent?.toLocaleLowerCase().includes(query);
    }
    for (const group of floatingCommandPanel.querySelectorAll(
      "[data-command-group]"
    )) {
      group.hidden = !group.querySelector("[data-command-item]:not([hidden])");
    }
    for (const details of floatingCommandPanel.querySelectorAll("details")) {
      if (query) {
        if (!commandOpenBeforeSearch.has(details)) commandOpenBeforeSearch.set(details, details.open);
        details.open = !details.hidden;
      } else if (commandOpenBeforeSearch.has(details)) {
        details.open = commandOpenBeforeSearch.get(details);
        commandOpenBeforeSearch.delete(details);
      }
    }
    const empty = floatingCommandPanel.querySelector("[data-command-empty]");
    if (empty) empty.hidden = !!floatingCommandPanel.querySelector("[data-command-item]:not([hidden])");
  };
  const floatingFocusables = () => Array.from(
    floatingWidget.root.querySelectorAll(
      'button, input, textarea, select, summary, a[href], [tabindex]:not([tabindex="-1"])'
    )
  ).filter((element) => !element.hasAttribute("disabled") && !element.closest("[hidden]") && !element.parentElement?.closest("details:not([open])"));
  const handleFloatingFocusTrap = (event) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!floatingWidget.isVisible()) return;
    const items = floatingFocusables();
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return;
    const active = document.activeElement;
    if (!(active instanceof Node) || !floatingWidget.root.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    }
  };
  const handleFloatingScrollKey = (event) => {
    if (event.key === "Escape" && floatingWidget.isVisible()) {
      event.preventDefault();
      event.stopPropagation();
      closeFloatingComposer();
      return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(event.key)) {
      return;
    }
    const eventTarget = event.target;
    if (eventTarget instanceof HTMLTextAreaElement || eventTarget instanceof HTMLSelectElement || eventTarget instanceof HTMLElement && eventTarget.isContentEditable) {
      return;
    }
    const nestedPanel = eventTarget instanceof Element ? eventTarget.closest(
      "[data-paragraph-list], [data-command-panel], .jt-floating__tools details"
    ) : null;
    const scrollTarget = nestedPanel && nestedPanel.scrollHeight > nestedPanel.clientHeight ? nestedPanel : floatingWidget.root;
    const pageDistance = Math.max(48, Math.floor(scrollTarget.clientHeight * 0.8));
    const distance = event.key === "ArrowUp" ? -48 : event.key === "ArrowDown" ? 48 : event.key === "PageUp" ? -pageDistance : pageDistance;
    event.preventDefault();
    event.stopPropagation();
    scrollTarget.scrollBy({ top: distance, behavior: "auto" });
  };
  function resizeAndClampFloatingWidget() {
    const size = getFloatingWidgetSize();
    setAndClampFloatingWidgetSize(size.width, size.height);
  }
  function setAndClampFloatingWidgetSize(width, height) {
    const viewport = getViewportSize();
    floatingWidget.setSize(width, height);
    const position = floatingWidget.getPosition();
    const marginX = viewport.width >= width + 24 ? 12 : 0;
    const marginY = viewport.height >= height + 24 ? 12 : 0;
    const maxX = Math.max(marginX, viewport.width - width - marginX);
    const maxY = Math.max(marginY, viewport.height - height - marginY);
    floatingWidget.moveTo(
      Math.min(maxX, Math.max(marginX, position.x)),
      Math.min(maxY, Math.max(marginY, position.y))
    );
  }
  function scheduleFloatingContentFit() {
    window.requestAnimationFrame(() => {
      if (!floatingWidget.isVisible()) return;
      const baseSize = getFloatingWidgetSize();
      const viewport = getViewportSize();
      const floatingShell = floatingWidget.root.querySelector(".jt-floating");
      const floatingTools = floatingWidget.root.querySelector(".jt-floating__tools");
      if (!floatingShell || !floatingTools) return;
      const shellStyle2 = window.getComputedStyle(floatingShell);
      const bottomInset = Number.parseFloat(shellStyle2.paddingBottom) + Number.parseFloat(shellStyle2.borderBottomWidth);
      const contentBottom = floatingTools.getBoundingClientRect().bottom - floatingShell.getBoundingClientRect().top;
      const fittedHeight = Math.min(
        Math.max(1, viewport.height - 24),
        Math.ceil(contentBottom + bottomInset)
      );
      setAndClampFloatingWidgetSize(baseSize.width, fittedHeight);
      window.requestAnimationFrame(() => {
        if (!floatingWidget.isVisible()) return;
        const overflow = Math.ceil(
          floatingWidget.root.scrollHeight - floatingWidget.root.clientHeight
        );
        if (overflow <= 1) return;
        setAndClampFloatingWidgetSize(
          baseSize.width,
          Math.min(Math.max(1, viewport.height - 24), fittedHeight + overflow + 2)
        );
      });
    });
  }
  const handleViewportResize = () => {
    resizeAndClampFloatingWidget();
    scheduleFloatingContentFit();
  };
  document.addEventListener("visibilitychange", handleVisibility);
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("focus", handleFocus);
  window.addEventListener("resize", handleViewportResize);
  window.visualViewport?.addEventListener("resize", handleViewportResize);
  retryButton.addEventListener("click", handleRetry);
  switchDraftButton.addEventListener("click", handleSwitchDraft);
  editor.addEventListener("input", handleEditorInput);
  editor.addEventListener("blur", flushParagraphPreview);
  recordButton.addEventListener("click", handleRecordClick);
  recordEditButton.addEventListener("click", handleRecordEditClick);
  cancelEditRecordingButton.addEventListener("click", handleCancelEditRecordingClick);
  cancelRecordingButton.addEventListener("click", handleCancelRecordingClick);
  undoButton.addEventListener("click", handleUndoClick);
  redoButton.addEventListener("click", handleRedoClick);
  historyButton.addEventListener("click", handleHistoryToggle);
  sendButton.addEventListener("click", handleSendClick);
  acceptProposalButton.addEventListener("click", handleAcceptProposalClick);
  rejectProposalButton.addEventListener("click", handleRejectProposalClick);
  acceptEditButton.addEventListener("click", handleAcceptEditClick);
  rejectEditButton.addEventListener("click", handleRejectEditClick);
  editCandidatesList.addEventListener("click", handleEditCandidateClick);
  cancelEditCandidatesButton.addEventListener("click", handleCancelEditCandidatesClick);
  grammarRepairSelect.addEventListener("change", handleGrammarRepairModeChange);
  debugEnabledToggle.addEventListener("change", handleDebugEnabledChange);
  contextCountInput.addEventListener("input", handleContextCountInput);
  referenceCacheLimitInput.addEventListener("input", handleReferenceCacheLimitInput);
  referenceAdmissionOccurrencesInput.addEventListener(
    "input",
    handleReferenceAdmissionOccurrencesInput
  );
  contextualToggle.addEventListener("change", handleSettingToggleChange);
  normalizationTimeoutInput.addEventListener("input", handleNormalizationTimeoutInput);
  debugRefreshButton.addEventListener("click", handleDebugRefreshClick);
  debugCopyButton.addEventListener("click", handleDebugCopyClick);
  debugClearButton.addEventListener("click", handleDebugClearClick);
  normalizationConnectionSelect.addEventListener("change", handleNormalizationConnectionChange);
  decisionConnectionSelect.addEventListener("change", handleDecisionConnectionChange);
  glossaryDefaultScopeSelect.addEventListener("change", handleGlossaryDefaultScopeChange);
  floatingGlossaryDefaultScopeSelect.addEventListener("change", handleGlossaryDefaultScopeChange);
  glossarySaveButton.addEventListener("click", handleSaveGlossaryClick);
  glossaryCancelButton.addEventListener("click", handleCancelGlossaryClick);
  glossaryUndoButton.addEventListener("click", handleUndoGlossaryClick);
  glossaryList.addEventListener("click", handleGlossaryListClick);
  glossarySearchInput.addEventListener("input", handleGlossarySearchInput);
  floatingGlossarySaveButton.addEventListener("click", handleFloatingSaveGlossaryClick);
  floatingGlossaryCancelButton.addEventListener("click", handleCancelGlossaryClick);
  floatingGlossaryUndoButton.addEventListener("click", handleUndoGlossaryClick);
  floatingGlossaryList.addEventListener("click", handleGlossaryListClick);
  floatingGlossarySearchInput.addEventListener("input", handleFloatingGlossarySearchInput);
  drawerOpenButton.addEventListener("click", handleOpenFloating);
  composerLauncher.addEventListener("click", handleOpenFloating);
  floatingCloseButton.addEventListener("click", handleCloseFloating);
  floatingCommandButton.addEventListener("click", handleCommandToggle);
  floatingCommandSearch.addEventListener("input", handleCommandSearch);
  floatingWidget.root.addEventListener("keydown", handleFloatingScrollKey);
  document.addEventListener("keydown", handleFloatingFocusTrap, true);
  render();
  void checkBackend();
  ctx.ready();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    alive = false;
    cancelActiveRecording("Recording cancelled during extension cleanup.");
    clearRecordingTimers();
    if (editGroupTimer) clearTimeout(editGroupTimer);
    if (paragraphRenderTimer) clearTimeout(paragraphRenderTimer);
    if (paragraphRenderDeadline) clearTimeout(paragraphRenderDeadline);
    registry.cancelAll();
    normalizationRegistry.cancelAll();
    sendRegistry.cancelAll();
    for (const dispose of disposers.splice(0)) dispose();
    document.removeEventListener("visibilitychange", handleVisibility);
    window.removeEventListener("pagehide", handlePageHide);
    window.removeEventListener("focus", handleFocus);
    window.removeEventListener("resize", handleViewportResize);
    window.visualViewport?.removeEventListener("resize", handleViewportResize);
    retryButton.removeEventListener("click", handleRetry);
    switchDraftButton.removeEventListener("click", handleSwitchDraft);
    editor.removeEventListener("input", handleEditorInput);
    editor.removeEventListener("blur", flushParagraphPreview);
    recordButton.removeEventListener("click", handleRecordClick);
    recordEditButton.removeEventListener("click", handleRecordEditClick);
    cancelEditRecordingButton.removeEventListener("click", handleCancelEditRecordingClick);
    cancelRecordingButton.removeEventListener("click", handleCancelRecordingClick);
    undoButton.removeEventListener("click", handleUndoClick);
    redoButton.removeEventListener("click", handleRedoClick);
    historyButton.removeEventListener("click", handleHistoryToggle);
    sendButton.removeEventListener("click", handleSendClick);
    acceptProposalButton.removeEventListener("click", handleAcceptProposalClick);
    rejectProposalButton.removeEventListener("click", handleRejectProposalClick);
    acceptEditButton.removeEventListener("click", handleAcceptEditClick);
    rejectEditButton.removeEventListener("click", handleRejectEditClick);
    editCandidatesList.removeEventListener("click", handleEditCandidateClick);
    cancelEditCandidatesButton.removeEventListener("click", handleCancelEditCandidatesClick);
    if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
    contextCountInput.removeEventListener("input", handleContextCountInput);
    referenceCacheLimitInput.removeEventListener("input", handleReferenceCacheLimitInput);
    referenceAdmissionOccurrencesInput.removeEventListener(
      "input",
      handleReferenceAdmissionOccurrencesInput
    );
    contextualToggle.removeEventListener("change", handleSettingToggleChange);
    normalizationTimeoutInput.removeEventListener("input", handleNormalizationTimeoutInput);
    grammarRepairSelect.removeEventListener("change", handleGrammarRepairModeChange);
    debugEnabledToggle.removeEventListener("change", handleDebugEnabledChange);
    debugRefreshButton.removeEventListener("click", handleDebugRefreshClick);
    debugCopyButton.removeEventListener("click", handleDebugCopyClick);
    debugClearButton.removeEventListener("click", handleDebugClearClick);
    normalizationConnectionSelect.removeEventListener("change", handleNormalizationConnectionChange);
    decisionConnectionSelect.removeEventListener("change", handleDecisionConnectionChange);
    glossaryDefaultScopeSelect.removeEventListener("change", handleGlossaryDefaultScopeChange);
    floatingGlossaryDefaultScopeSelect.removeEventListener(
      "change",
      handleGlossaryDefaultScopeChange
    );
    glossarySaveButton.removeEventListener("click", handleSaveGlossaryClick);
    glossaryCancelButton.removeEventListener("click", handleCancelGlossaryClick);
    glossaryUndoButton.removeEventListener("click", handleUndoGlossaryClick);
    glossaryList.removeEventListener("click", handleGlossaryListClick);
    glossarySearchInput.removeEventListener("input", handleGlossarySearchInput);
    floatingGlossarySaveButton.removeEventListener("click", handleFloatingSaveGlossaryClick);
    floatingGlossaryCancelButton.removeEventListener("click", handleCancelGlossaryClick);
    floatingGlossaryUndoButton.removeEventListener("click", handleUndoGlossaryClick);
    floatingGlossaryList.removeEventListener("click", handleGlossaryListClick);
    floatingGlossarySearchInput.removeEventListener("input", handleFloatingGlossarySearchInput);
    drawerOpenButton.removeEventListener("click", handleOpenFloating);
    composerLauncher.removeEventListener("click", handleOpenFloating);
    floatingCloseButton.removeEventListener("click", handleCloseFloating);
    floatingCommandButton.removeEventListener("click", handleCommandToggle);
    floatingCommandSearch.removeEventListener("input", handleCommandSearch);
    floatingWidget.root.removeEventListener("keydown", handleFloatingScrollKey);
    document.removeEventListener("keydown", handleFloatingFocusTrap, true);
    normalizationModelPicker.destroy();
    nativeSttObserver.disconnect();
    if (nativeSttScanFrame !== null) cancelAnimationFrame(nativeSttScanFrame);
    for (const button of document.querySelectorAll(".jt-native-stt-hidden"))
      button.classList.remove("jt-native-stt-hidden");
    composerLauncher.remove();
    composerLauncherStyle.remove();
    floatingWidget.destroy();
    inputAction.destroy();
    tab.destroy();
  };
  const removeTeardownListener = ctx.onTeardown?.(cleanup);
  if (removeTeardownListener) disposers.push(removeTeardownListener);
  return cleanup;
}
function renderConnectionOptions(select, connections, selectedId, defaultLabel = "Main connection") {
  select.replaceChildren();
  const main = document.createElement("option");
  main.value = "";
  main.textContent = defaultLabel;
  select.append(main);
  for (const connection of connections) {
    const option = document.createElement("option");
    option.value = connection.id;
    option.textContent = `${connection.name} \u2014 ${connection.provider}${connection.model ? ` \u2014 ${connection.model}` : ""}${connection.isDefault ? " (default)" : ""}`;
    select.append(option);
  }
  if (selectedId && !connections.some((connection) => connection.id === selectedId)) {
    const unavailable = document.createElement("option");
    unavailable.value = selectedId;
    unavailable.textContent = "Previously selected connection (unavailable)";
    select.append(unavailable);
  }
  select.value = selectedId ?? "";
}
function renderGlossary(container, entries, query = "", hasActiveChat = true) {
  container.replaceChildren();
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleEntries = normalizedQuery ? entries.filter(
    (entry) => [entry.canonical, ...entry.variants, ...entry.forbidden ?? [], entry.hint].some(
      (value) => value.toLocaleLowerCase().includes(normalizedQuery)
    )
  ) : [...entries];
  container.classList.toggle("jt-glossary--scrolling", visibleEntries.length > 6);
  if (!visibleEntries.length) {
    const empty = document.createElement("p");
    empty.className = "jt-empty";
    empty.textContent = entries.length ? "No glossary entries match this search." : "No glossary entries yet. Confirmed explicit spelling can add them automatically.";
    container.append(empty);
    return;
  }
  for (const entry of visibleEntries) {
    const row = document.createElement("div");
    row.className = "jt-glossary-row";
    const text = document.createElement("p");
    text.textContent = `${entry.canonical}${entry.variants.length ? ` \u2014 heard as: ${entry.variants.join(", ")}` : ""}${entry.forbidden?.length ? ` \u2014 never transcribed as: ${entry.forbidden.join(", ")}` : ""}${entry.hint ? ` \u2014 ${entry.hint}` : ""} \u2014 source: ${entry.source === "explicit-spelling" ? "explicit spelling" : "manual"} \u2014 used ${entry.useCount} ${entry.useCount === 1 ? "time" : "times"}`;
    const actions = document.createElement("div");
    actions.className = "jt-actions";
    const globalLabel = document.createElement("label");
    const globalToggle = document.createElement("input");
    globalToggle.type = "checkbox";
    globalToggle.checked = (entry.scope ?? "global") === "global";
    globalToggle.disabled = !hasActiveChat;
    if (!hasActiveChat) globalToggle.title = "Select a chat before changing entry scope.";
    globalToggle.dataset.glossaryAction = "toggle-global";
    globalToggle.dataset.entryId = entry.id;
    globalLabel.append(globalToggle, " Global");
    actions.append(globalLabel);
    for (const action of ["edit", "delete"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.glossaryAction = action;
      button.dataset.entryId = entry.id;
      button.textContent = action === "edit" ? "Edit" : "Delete";
      actions.append(button);
    }
    row.append(text, actions);
    container.append(row);
  }
}
function attachParagraphEditing(row, text, lineIndex, line, editLabel, onEdit) {
  let pressTimer = null;
  let longPressed = false;
  const cancelPress = () => {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  };
  const beginEdit = () => {
    cancelPress();
    if (row.querySelector("textarea")) return;
    const input = document.createElement("textarea");
    input.className = "jt-paragraph-input";
    input.value = line;
    input.rows = Math.min(6, Math.max(2, Math.ceil(line.length / 60)));
    input.setAttribute("aria-label", editLabel);
    let settled = false;
    const finish = (commit) => {
      if (settled) return;
      settled = true;
      input.remove();
      text.hidden = false;
      if (commit) onEdit(lineIndex, line, input.value);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    text.hidden = true;
    row.append(input);
    input.focus();
  };
  row.tabIndex = 0;
  row.addEventListener("dblclick", beginEdit);
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === row) beginEdit();
  });
  row.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") return;
    event.stopPropagation();
    if (event.target instanceof HTMLTextAreaElement) return;
    longPressed = false;
    cancelPress();
    pressTimer = setTimeout(() => {
      longPressed = true;
      beginEdit();
    }, 500);
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"])
    row.addEventListener(type, cancelPress);
  row.addEventListener("contextmenu", (event) => {
    if (event.target instanceof HTMLTextAreaElement) {
      event.stopPropagation();
      return;
    }
    if (event.pointerType === "mouse" && !longPressed) return;
    event.preventDefault();
    event.stopPropagation();
    if (!longPressed) beginEdit();
    longPressed = false;
  });
}
function renderParagraphs(container, cleanText, onEdit) {
  container.replaceChildren();
  if (cleanText.length === 0) {
    const row = document.createElement("div");
    row.className = "jt-paragraph-row jt-paragraph-row--separator";
    row.setAttribute("aria-label", "Empty draft paragraph");
    const number = document.createElement("span");
    number.className = "jt-paragraph-number";
    number.setAttribute("aria-hidden", "true");
    const empty = document.createElement("span");
    empty.className = "jt-empty jt-paragraph-text";
    empty.textContent = "Empty draft. Double-click or long-press to type.";
    row.append(number, empty);
    if (onEdit) attachParagraphEditing(row, empty, 0, "", "Edit empty draft paragraph", onEdit);
    container.append(row);
    return;
  }
  let ordinal = 0;
  for (const [lineIndex, line] of cleanText.split("\n").entries()) {
    const row = document.createElement("div");
    row.className = "jt-paragraph-row";
    if (line.trim().length === 0) {
      row.classList.add("jt-paragraph-row--separator");
      row.setAttribute("aria-label", "Blank paragraph separator");
      const number2 = document.createElement("span");
      number2.className = "jt-paragraph-number";
      number2.setAttribute("aria-hidden", "true");
      const text2 = document.createElement("span");
      text2.className = "jt-paragraph-text";
      row.append(number2, text2);
      if (onEdit)
        attachParagraphEditing(
          row,
          text2,
          lineIndex,
          line,
          `Edit blank draft line ${lineIndex + 1}`,
          onEdit
        );
      container.append(row);
      continue;
    }
    ordinal += 1;
    const number = document.createElement("span");
    number.className = "jt-paragraph-number";
    number.textContent = String(ordinal);
    number.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "jt-paragraph-text";
    text.textContent = line;
    row.append(number, text);
    if (onEdit)
      attachParagraphEditing(row, text, lineIndex, line, `Edit paragraph ${ordinal}`, onEdit);
    container.append(row);
  }
}
function renderDiff(snapshot, panel, paragraphs, removed, added) {
  const diff = snapshot?.latestDiff;
  panel.hidden = !diff;
  if (!diff) return;
  paragraphs.textContent = diff.affectedParagraphOrdinals.length ? `Affected paragraph${diff.affectedParagraphOrdinals.length === 1 ? "" : "s"}: ${diff.affectedParagraphOrdinals.join(", ")}` : "Draft-level change";
  removed.textContent = diff.removed || "\u2205";
  added.textContent = diff.added || "\u2205";
}
function renderHistory(list, snapshot) {
  list.replaceChildren();
  for (const entry of snapshot?.history ?? []) {
    const item = document.createElement("li");
    const kind = entry.kind === "undo" ? "Undo" : entry.kind === "redo" ? "Redo" : entry.kind === "recording-append" ? "Recording appended" : entry.kind === "automated-edit" ? "Approved voice edit" : entry.kind === "recording-undo" ? "Recording removed" : "Manual edit";
    const affected = entry.diff.affectedParagraphOrdinals.length ? ` \xB7 paragraph ${entry.diff.affectedParagraphOrdinals.join(", ")}` : "";
    item.textContent = `${kind} \xB7 v${entry.beforeVersion} \u2192 v${entry.afterVersion}${affected}`;
    list.append(item);
  }
}
function joinTranscriptUpdates(finalSegments, interimText) {
  return [...finalSegments, interimText].filter(Boolean).join(" ").trim();
}
function detectQuotationBoundaryHint(input) {
  const trimmed = input.trim();
  if (/^begin\s+single\b[\s\S]*\bend\s+single[.,;:!?]*$/iu.test(trimmed)) return "single";
  if (/^(?:begin(?:ning|s)?(?:\s+the)?|again)\s+speech\b[\s\S]*\bend(?:ing|s)?\s+speech[.,;:!?]*$/iu.test(trimmed))
    return "double";
  const doubleOpening = /^(?:open\s+)?(?:quote|quotation)(?:\s+marks?)?\b/iu;
  const doubleClosing = /\b(?:close\s+)?(?:quote|quotation)(?:\s+marks?)?[.,;:!?]*$/iu;
  const singleOpening = /^(?:open\s+)?single\s+(?:quote|quotation)(?:\s+marks?)?\b/iu;
  const singleClosing = /\b(?:close\s+)?single\s+(?:quote|quotation)(?:\s+marks?)?[.,;:!?]*$/iu;
  const singleCount = trimmed.match(/\b(?:open\s+|close\s+)?single\s+(?:quote|quotation)(?:\s+marks?)?\b/giu)?.length ?? 0;
  const doubleCount = trimmed.match(/\b(?:open\s+|close\s+)?(?<!single\s)(?:quote|quotation)(?:\s+marks?)?\b/giu)?.length ?? 0;
  if (singleCount >= 2 && singleOpening.test(trimmed) && singleClosing.test(trimmed))
    return "single";
  if (doubleCount >= 2 && doubleOpening.test(trimmed) && doubleClosing.test(trimmed))
    return "double";
  return null;
}
function formatDuration(durationMs) {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1e3));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
function describeRecordingError(error) {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError") {
    return "Microphone access was denied. No transcript was appended.";
  }
  if (name === "NotFoundError") {
    return "No microphone is available. No transcript was appended.";
  }
  if (name === "NotReadableError") {
    return "The microphone is unavailable or already in use. No transcript was appended.";
  }
  if (name === "AbortError") return "Recording cancelled. No transcript was appended.";
  return "Speech transcription failed. No transcript was appended; you may record again.";
}
function grantLabel(granted, permission) {
  return granted.includes(permission) ? "granted" : "not granted";
}
function draftBackupKey(chatId) {
  return `__jarvistypeDraftBackup:${chatId}`;
}
function saveDraftBackup(chatId, text) {
  try {
    window.sessionStorage.setItem(draftBackupKey(chatId), text);
  } catch {
  }
}
function loadDraftBackup(chatId) {
  try {
    const text = window.sessionStorage.getItem(draftBackupKey(chatId));
    return text !== null && text.length <= MAX_DRAFT_CHARACTERS ? text : null;
  } catch {
    return null;
  }
}
function clearDraftBackup(chatId) {
  try {
    window.sessionStorage.removeItem(draftBackupKey(chatId));
  } catch {
  }
}
function floatingMarkup() {
  const commands = COMMAND_GROUPS.map(
    (group) => `
      <details class="jt-command-group" data-command-group>
        <summary><span>${group.title}</span><span class="jt-command-count">${group.examples.length} topics</span></summary>
        <div class="jt-command-topics">
          ${group.examples.map(
      ([activation, example]) => {
        const sections = COMMAND_DETAILS[activation];
        const content = sections ? `<ul class="jt-command-explanations">${sections.map(({ label, text }) => `<li><strong>${label}</strong><span>${text}</span></li>`).join("")}</ul><span hidden>${example}</span>` : `<p>${example}</p>`;
        return `<details class="jt-command-item" data-command-item><summary>${activation}</summary>${content}</details>`;
      }
    ).join("")}
        </div>
      </details>`
  ).join("");
  return `
    <aside class="jt-shell jt-floating" aria-label="JarvisType floating composer">
      <header class="jt-floating__bar">
        <h2 class="jt-brand">${JARVISTYPE_ICON_SVG}<span>JarvisType</span></h2>
        <button type="button" data-close-floating aria-label="Close JarvisType">Close</button>
      </header>
      <div class="jt-floating__body">
        <div data-floating-composer-mount></div>
        <div class="jt-floating__tools">
          <div class="jt-tools-row">
            <button type="button" data-command-toggle aria-expanded="false" aria-controls="jt-command-panel">Command list</button>
            <details>
              <summary>Glossary</summary>
              <div class="jt-form-grid">
                <label>Search glossary<input type="search" placeholder="Search spellings, variants, forbidden words, or hints" data-floating-glossary-search></label>
                <label>Canonical spelling<input type="text" maxlength="200" placeholder="Pip-Boy" data-floating-glossary-canonical></label>
                <label>Heard-as variants<input type="text" maxlength="1000" placeholder="pip boy, Pipboy" data-floating-glossary-variants></label>
                <label>Never transcribe as<input type="text" maxlength="1000" placeholder="Alice, Alyce" data-floating-glossary-forbidden></label>
                <label>Optional hint<input type="text" maxlength="500" placeholder="Fallout wrist device" data-floating-glossary-hint></label>
                <label>Default glossary scope<select data-floating-glossary-default-scope><option value="local">This chat</option><option value="global">All chats</option></select></label>
                <label><span><input type="checkbox" data-floating-glossary-global> Use this entry in all chats</span></label>
                <small data-floating-glossary-scope-notice hidden>Select a chat to create a chat-specific glossary entry. New entries created here are global.</small>
              </div>
              <div class="jt-actions">
                <button type="button" data-floating-glossary-save>Add entry</button>
                <button type="button" data-floating-glossary-cancel hidden>Cancel edit</button>
                <button type="button" data-floating-glossary-undo disabled>Undo change</button>
              </div>
              <div class="jt-glossary" data-floating-glossary-list></div>
            </details>
          </div>
          <section id="jt-command-panel" data-command-panel hidden aria-label="Available voice edit commands">
            <label class="jt-form-grid">Search commands<input type="search" placeholder="Search commands or examples" data-command-search></label>
            <p class="jt-command-help">Choose a category, then a topic for examples and details. Search covers the full list.</p>
            <p class="jt-empty" data-command-empty hidden>No commands match your search.</p>
            <div class="jt-command-list">${commands}</div>
          </section>
        </div>
      </div>
    </aside>`;
}
function shellMarkup() {
  return `
    <style>
      .jt-shell { box-sizing: border-box; display: grid; gap: 1rem; padding: 1rem; min-width: 0; }
      .jt-shell *, .jt-shell *::before, .jt-shell *::after { box-sizing: border-box; }
      .jt-shell h2, .jt-shell h3, .jt-shell h4, .jt-shell p { margin: 0; }
      .jt-brand { display: inline-flex; align-items: center; gap: .5rem; }
      .jt-brand-icon { width: 1.35em; height: 1.35em; flex: 0 0 auto; }
      .jt-shell__header, .jt-shell__card { display: grid; gap: .7rem; min-width: 0; }
      .jt-shell__eyebrow { font-size: .78rem; opacity: .72; text-transform: uppercase; letter-spacing: .08em; }
      .jt-shell__card { padding: .85rem; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: .75rem; }
      .jt-shell__status-grid { display: grid; gap: .4rem; font-size: .88rem; overflow-wrap: anywhere; }
      .jt-shell__notice { padding: .7rem; border-radius: .5rem; background: color-mix(in srgb, currentColor 8%, transparent); }
      .jt-shell__warning { padding: .7rem; border: 1px solid #d69e2e; border-radius: .5rem; }
      .jt-draft-editor { width: 100%; min-height: 11rem; resize: vertical; border-radius: .55rem; padding: .75rem; font: inherit; line-height: 1.5; }
      .jt-draft-meta { font-size: .78rem; opacity: .75; overflow-wrap: anywhere; }
      .jt-paragraphs { display: block; max-height: min(18rem, 34vh); padding: .6rem; border-radius: .5rem; background: color-mix(in srgb, currentColor 6%, transparent); overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
      .jt-paragraphs:focus-visible { outline: 2px solid #d69e2e; outline-offset: 2px; }
      .jt-paragraph-row { display: grid; grid-template-columns: 2rem minmax(0, 1fr); gap: .5rem; min-width: 0; min-height: 1.5rem; align-items: start; line-height: 1.5; }
      .jt-paragraph-row + .jt-paragraph-row { margin-top: .25rem; }
      .jt-paragraph-row--separator { min-height: 1.5rem; }
      .jt-paragraph-row { -webkit-touch-callout: none; touch-action: manipulation; cursor: text; border-radius: .35rem; }
      .jt-paragraph-row:focus-visible { outline: 2px solid #d69e2e; outline-offset: 2px; }
      .jt-paragraph-input { width: 100%; min-width: 0; box-sizing: border-box; font: inherit; line-height: 1.5; padding: .35rem .5rem; border-radius: .4rem; resize: vertical; }
      .jt-paragraph-number { text-align: right; opacity: .6; user-select: none; }
      .jt-paragraph-text { white-space: pre-wrap; overflow-wrap: anywhere; }
      .jt-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
      .jt-shell button { min-height: 2.35rem; padding: .48rem .75rem; border: 1px solid color-mix(in srgb, currentColor 28%, transparent); border-radius: .5rem; background: color-mix(in srgb, currentColor 9%, transparent); color: inherit; font: inherit; font-weight: 600; line-height: 1.2; cursor: pointer; }
      .jt-shell button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 15%, transparent); border-color: color-mix(in srgb, currentColor 45%, transparent); }
      .jt-shell button:focus-visible { outline: 2px solid #d69e2e; outline-offset: 2px; }
      .jt-shell button:disabled { cursor: not-allowed; opacity: .55; }
      .jt-shell [data-record-message], .jt-shell [data-record-edit], .jt-shell [data-send], .jt-shell [data-proposal-accept], .jt-shell [data-edit-accept] { border-color: #d69e2e; background: color-mix(in srgb, #d69e2e 18%, transparent); }
      .jt-history-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .5rem; width: 100%; }
      .jt-history-row > button { width: 100%; min-width: 0; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .jt-record-row { display: flex; gap: .5rem; width: 100%; }
      .jt-record-slot { flex: 1 1 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; min-width: 0; }
      .jt-record-slot > button { grid-row: 1; width: 100%; min-width: 0; margin: 0; padding-inline: .4rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; transition: background-color .3s ease, border-color .3s ease, color .3s ease; }
      .jt-record-slot > [data-record-message], .jt-record-slot > [data-record-edit] { grid-column: 1 / -1; }
      .jt-record-slot[data-live="true"] > [data-record-message], .jt-record-slot[data-live="true"] > [data-record-edit] { grid-column: 1; }
      .jt-record-slot > [data-cancel-recording], .jt-record-slot > [data-cancel-edit-recording] { grid-column: 2; }
      .jt-record-slot[data-normalizing="true"] > [data-cancel-recording], .jt-record-slot[data-normalizing="true"] > [data-cancel-edit-recording] { grid-column: 1 / -1; }
      .jt-record-slot[data-normalizing="true"] > [data-cancel-recording], .jt-record-slot[data-normalizing="true"] > [data-cancel-edit-recording] { display: grid; grid-template-columns: minmax(0, 1fr) max-content minmax(0, 1fr); align-items: center; }
      .jt-record-slot[data-normalizing="true"] > [data-cancel-recording]::before, .jt-record-slot[data-normalizing="true"] > [data-cancel-edit-recording]::before { content: '\u2715'; text-align: center; }
      .jt-record-slot[data-normalizing="true"] > [data-cancel-recording]::after, .jt-record-slot[data-normalizing="true"] > [data-cancel-edit-recording]::after { content: ''; }
      .jt-record-slot[data-normalizing="true"] > [data-record-message], .jt-record-slot[data-normalizing="true"] > [data-record-edit] { visibility: hidden; }
      .jt-actions > [data-send] { flex: 1 1 100%; }
      .jt-shell [data-recording-state="starting"] { border-color: #ecc94b; background: #ecc94b; color: #1a1a1a; font-weight: 700; }
      .jt-shell [data-recording-state="recording"] { border-color: #e53e3e; background: #e53e3e; color: #ffffff; font-weight: 700; }
      .jt-shell [data-record-message]:hover:not(:disabled), .jt-shell [data-record-edit]:hover:not(:disabled), .jt-shell [data-send]:hover:not(:disabled), .jt-shell [data-proposal-accept]:hover:not(:disabled), .jt-shell [data-edit-accept]:hover:not(:disabled) { background: color-mix(in srgb, #d69e2e 28%, transparent); }
      .jt-voice { display: grid; gap: .55rem; padding: .7rem; border-radius: .5rem; background: color-mix(in srgb, currentColor 6%, transparent); }
      .jt-voice__meta { display: flex; flex-wrap: wrap; gap: .35rem 1rem; font-size: .8rem; opacity: .78; }
      .jt-voice__transcript { min-height: 2.5rem; padding: .55rem; border-left: .2rem solid color-mix(in srgb, currentColor 35%, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }
      .jt-voice__transcript--provisional { font-style: italic; opacity: .72; }
      .jt-voice [data-phase="recording"] { color: #e53e3e; font-weight: 700; }
      .jt-diff { display: grid; gap: .4rem; padding: .65rem; border-radius: .5rem; background: color-mix(in srgb, currentColor 6%, transparent); }
      .jt-diff__line { display: grid; grid-template-columns: 4.5rem minmax(0, 1fr); gap: .5rem; }
      .jt-diff del, .jt-diff ins { white-space: pre-wrap; overflow-wrap: anywhere; }
      .jt-history { max-height: 12rem; overflow: auto; padding-inline-start: 1.4rem; }
      .jt-form-grid { display: grid; gap: .5rem; }
      .jt-form-grid label { display: grid; gap: .25rem; font-size: .85rem; }
      .jt-setting-warning { color: #e53e3e; font-weight: 600; }
      .jt-form-grid input, .jt-form-grid select { width: 100%; min-width: 0; min-height: 2.3rem; padding: .4rem .55rem; }
      .jt-proposal { display: grid; gap: .55rem; padding: .7rem; border: 1px solid #d69e2e; border-radius: .5rem; }
      .jt-proposal pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; padding: .55rem; background: color-mix(in srgb, currentColor 6%, transparent); }
      .jt-proposal__details { display: grid; gap: .55rem; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: .45rem; padding: .55rem; }
      .jt-proposal__details summary { cursor: pointer; font-weight: 700; }
      .jt-proposal__details[open] summary { margin-bottom: .55rem; }
      .jt-debug-output { width: 100%; min-height: 12rem; resize: vertical; padding: .55rem; border-radius: .45rem; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .78rem; white-space: pre; overflow: auto; }
      .jt-candidate-list { display: grid; gap: .5rem; }
      .jt-candidate-list button { text-align: start; white-space: normal; }
      .jt-glossary { display: grid; gap: .55rem; }
      .jt-glossary--scrolling { max-height: 22rem; overflow-y: auto; overscroll-behavior: contain; padding-right: .25rem; }
      .jt-glossary-row { display: grid; gap: .35rem; padding: .55rem; border-radius: .45rem; background: color-mix(in srgb, currentColor 6%, transparent); overflow-wrap: anywhere; }
      .jt-launch { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: .75rem; align-items: center; padding: .8rem; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: .75rem; }
      .jt-launch button { font-weight: 700; }
      .jt-floating-host { scrollbar-gutter: stable; -webkit-overflow-scrolling: touch; }
      .jt-floating { box-sizing: border-box; display: grid; grid-template-rows: auto auto; align-content: start; width: 100%; min-width: 0; min-height: 100%; overflow: visible; border: 1px solid color-mix(in srgb, currentColor 24%, transparent); border-radius: .9rem; background: var(--background, #171717); color: var(--foreground, inherit); box-shadow: 0 18px 55px rgb(0 0 0 / .38); }
      .jt-floating__bar { position: sticky; z-index: 10; top: 0; display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding: .55rem .7rem; border-bottom: 1px solid color-mix(in srgb, currentColor 14%, transparent); background: var(--background, #171717); cursor: move; }
      .jt-floating__bar h2 { font-size: 1rem; }
      .jt-floating__body { min-height: 0; overflow: visible; }
      .jt-floating__body > .jt-shell__card { margin: .75rem; }
      .jt-floating__tools { display: grid; gap: .65rem; margin-top: 1rem; padding: .55rem .7rem; border-top: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
      .jt-tools-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; width: 100%; align-items: start; }
      .jt-tools-row > button, .jt-tools-row > details { width: 100%; min-width: 0; min-height: 2.35rem; margin: 0; }
      .jt-tools-row > button { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: start; border-color: color-mix(in srgb, currentColor 15%, transparent); border-radius: .6rem; background: transparent; }
      .jt-tools-row > button::before { content: '\u25B8 '; }
      .jt-tools-row > button[aria-expanded="true"]::before { content: '\u25BE '; }
      .jt-tools-row > details:not([open]):hover { background: color-mix(in srgb, currentColor 15%, transparent); border-color: color-mix(in srgb, currentColor 45%, transparent); }
      .jt-tools-row > details > summary:focus-visible { outline: 2px solid #d69e2e; outline-offset: 2px; }
      .jt-composer__pane { display: grid; align-content: start; gap: .7rem; min-width: 0; }
      .jt-floating details { border: 1px solid color-mix(in srgb, currentColor 15%, transparent); border-radius: .6rem; padding: .6rem; }
      .jt-floating .jt-tools-row > details { padding: .48rem .75rem; }
      .jt-floating summary { cursor: pointer; font-weight: 700; }
      .jt-floating .jt-proposal pre { max-height: none; overflow: visible; }
      .jt-decision { position: sticky; bottom: 0; z-index: 5; display: grid; gap: .4rem; margin: .4rem 0; padding: .5rem .6rem; border: 1px solid #d69e2e; border-radius: .6rem; background: var(--background, #171717); box-shadow: 0 -6px 16px rgb(0 0 0 / .3); }
      .jt-decision__summary { margin: 0; font-size: .85rem; overflow-wrap: anywhere; }
      .jt-decision__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; }
      .jt-decision__actions [data-proposal-accept], .jt-decision__actions [data-edit-accept] { border-color: #d69e2e; background: color-mix(in srgb, #d69e2e 18%, transparent); }
      .jt-command-list { display: grid; gap: .75rem; margin-top: .65rem; }
      .jt-command-help { margin-top: .5rem !important; opacity: .75; font-size: .85rem; line-height: 1.45; }
      .jt-floating .jt-command-group { padding: .7rem .8rem; }
      .jt-command-group > summary { display: flex; align-items: center; justify-content: space-between; gap: .75rem; list-style: none; }
      .jt-command-group > summary::-webkit-details-marker { display: none; }
      .jt-command-group > summary > span:first-child::before { content: '\u25B8 '; }
      .jt-command-group[open] > summary > span:first-child::before { content: '\u25BE '; }
      .jt-command-count { font-size: .75rem; font-weight: 400; opacity: .7; white-space: nowrap; }
      .jt-command-topics { display: grid; gap: .4rem; margin-top: .65rem; }
      .jt-floating .jt-command-item { border-color: transparent; background: color-mix(in srgb, currentColor 5%, transparent); padding: .55rem .65rem; }
      .jt-command-item > summary { font-size: .9rem; }
      .jt-command-item > p { margin: .55rem 0 .1rem !important; line-height: 1.6; overflow-wrap: anywhere; }
      .jt-command-explanations { display: grid; gap: .7rem; padding: 0; margin: .7rem 0 .15rem; list-style: none; }
      .jt-command-explanations li { display: grid; gap: .2rem; line-height: 1.5; overflow-wrap: anywhere; }
      .jt-command-explanations li strong { font-size: .82rem; }
      .jt-command-list summary:focus-visible { outline: 2px solid #d69e2e; outline-offset: 3px; }
      .jt-empty { opacity: .65; font-style: italic; }
      .jt-shell [hidden] { display: none !important; }
      [data-state="ready"] { color: #38a169; }
      [data-state="unavailable"] { color: #e53e3e; }
      @media (min-width: ${NARROW_COMPOSER_BREAKPOINT_PX}px) {
        .jt-floating__body { display: block; }
        .jt-floating [data-floating-composer-mount] { min-height: 0; }
        .jt-floating [data-composer-surface] { grid-template-columns: minmax(0, 1.15fr) minmax(20rem, .85fr); align-items: stretch; height: auto; overflow: visible; }
        .jt-floating .jt-composer__pane { min-height: 0; overflow: visible; padding-right: .25rem; }
        .jt-floating .jt-draft-editor { min-height: 10rem; }
        .jt-floating__tools > section, .jt-tools-row > details { max-height: 24rem; overflow-y: auto; overscroll-behavior: contain; }
      }
    </style>
    <main class="jt-shell" aria-labelledby="jt-title">
      <header class="jt-shell__header">
        <p class="jt-shell__eyebrow">Phase 7 release-candidate hardening \xB7 v${APP_VERSION}</p>
        <h2 id="jt-title" class="jt-brand">${JARVISTYPE_ICON_SVG}<span>JarvisType</span></h2>
        <p>Compose privately, review every change, and send only when you confirm.</p>
      </header>

      <section class="jt-launch" aria-label="Floating composer launcher">
        <div>
          <h3>Voice composer</h3>
          <p class="jt-draft-meta">Opens near the message input and keeps this drawer available for glossary and settings.</p>
        </div>
        <button type="button" class="jt-brand" data-open-floating aria-label="Open JarvisType floating composer">${JARVISTYPE_ICON_SVG}<span>Open JarvisType</span></button>
      </section>

      <section class="jt-shell__card" aria-labelledby="jt-connection-title">
        <h3 id="jt-connection-title">Connection and ownership</h3>
        <div class="jt-shell__status-grid">
          <p>Backend: <strong data-backend-status data-state="connecting">Connecting\u2026</strong></p>
          <p data-host-versions>Host versions pending</p>
          <p data-active-chat>Active chat: none</p>
          <p data-owner-chat>Draft owner: not loaded</p>
          <p data-permission-status>Permissions: checking\u2026</p>
        </div>
        <p class="jt-shell__notice" role="status" aria-live="polite" data-shell-status>Connecting to the JarvisType backend\u2026</p>
        <div class="jt-shell__warning" data-chat-mismatch hidden>
          <p><strong>Different active chat.</strong> This draft stays attached to its original chat and cannot be sent here.</p>
        </div>
        <div class="jt-actions">
          <button type="button" data-retry-backend hidden>Retry backend connection</button>
          <button type="button" data-switch-draft hidden>Open active chat\u2019s draft</button>
        </div>
      </section>

      <div data-composer-bootstrap hidden>
      <section class="jt-shell__card" data-composer-surface aria-labelledby="jt-draft-title">
        <div class="jt-composer__pane jt-composer__draft-pane">
        <h3 id="jt-draft-title">Numbered draft</h3>
        <p id="jt-draft-help">Double-click or long-press a paragraph to edit it. Numbers are never copied or sent.</p>
        <p class="jt-draft-meta" data-draft-meta>Draft not loaded</p>

        <div class="jt-paragraphs" data-paragraph-list role="region" aria-label="Numbered draft paragraphs" aria-live="polite"></div>
        <div class="jt-draft-full" data-draft-full hidden aria-hidden="true">
          <textarea class="jt-draft-editor" data-draft-editor maxlength="${MAX_DRAFT_CHARACTERS}" aria-describedby="jt-draft-help" aria-label="JarvisType private working draft" disabled></textarea>
        </div>
        </div>

        <div class="jt-composer__pane jt-composer__action-pane">
        <section class="jt-proposal" data-normalization-proposal hidden aria-labelledby="jt-proposal-title">
          <h4 id="jt-proposal-title">Review normalized transcript</h4>
          <p><strong>Proposed text</strong></p>
          <pre data-proposal-candidate></pre>
          <details class="jt-proposal__details">
            <summary>Raw transcript and normalization details</summary>
            <p><strong>Raw provider transcript</strong></p>
            <pre data-proposal-raw></pre>
            <p class="jt-draft-meta" data-proposal-meta></p>
          </details>
        </section>
        <section class="jt-proposal" data-edit-candidates hidden aria-labelledby="jt-edit-candidates-title">
          <h4 id="jt-edit-candidates-title">Choose the intended edit target</h4>
          <p><strong>Spoken instruction</strong></p>
          <pre data-edit-candidates-instruction></pre>
          <div class="jt-candidate-list" data-edit-candidates-list></div>
          <div class="jt-actions">
            <button type="button" data-edit-candidates-cancel>Cancel selection</button>
          </div>
        </section>
        <section class="jt-proposal" data-edit-proposal hidden aria-labelledby="jt-edit-proposal-title">
          <h4 id="jt-edit-proposal-title">Review interpreted edit</h4>
          <p><strong>Proposed draft</strong></p>
          <pre data-edit-after></pre>
          <details class="jt-proposal__details">
            <summary>Instruction and technical details</summary>
            <p><strong>Spoken instruction</strong></p>
            <pre data-edit-instruction></pre>
            <p><strong>Structured operations</strong></p>
            <pre data-edit-operations></pre>
            <p><strong>Before</strong></p>
            <pre data-edit-before></pre>
          </details>
        </section>
        <section class="jt-voice" aria-labelledby="jt-voice-title">
          <h4 id="jt-voice-title">Voice message segment</h4>
          <p role="status" aria-live="polite" data-voice-status>Ready to record a message segment.</p>
          <div class="jt-voice__meta">
            <span data-voice-elapsed>Elapsed: 0:00</span>
            <span data-voice-provider>Provider: Lumiverse selection</span>
            <span data-voice-segment-count>Committed recording segments: 0</span>
          </div>
          <p class="jt-voice__transcript jt-voice__transcript--provisional" data-voice-provisional hidden></p>
          <p class="jt-voice__transcript" data-voice-final>No completed recording yet.</p>
          <div class="jt-record-row" aria-label="Voice composition controls">
            <div class="jt-record-slot" data-record-slot="message">
              <button type="button" data-record-message disabled>Record</button>
              <button type="button" data-cancel-recording aria-label="Cancel recording" title="Cancel recording" style="visibility: hidden" disabled>\u2715</button>
            </div>
            <div class="jt-record-slot" data-record-slot="edit">
              <button type="button" data-record-edit disabled>Edit</button>
              <button type="button" data-cancel-edit-recording aria-label="Cancel edit recording" title="Cancel edit recording" style="visibility: hidden" disabled>\u2715</button>
            </div>
          </div>
        </section>
        <div class="jt-actions">
          <button type="button" data-send disabled>Confirm &amp; Send</button>
        </div>
        <div class="jt-history-row">
          <button type="button" data-undo disabled>Undo</button>
          <button type="button" data-redo disabled>Redo</button>
          <button type="button" data-history-toggle disabled>History</button>
        </div>

        <section class="jt-diff" data-diff-panel hidden aria-labelledby="jt-diff-title">
          <h4 id="jt-diff-title">Latest change</h4>
          <p data-diff-paragraphs></p>
          <div class="jt-diff__line"><strong>Removed</strong><del data-diff-removed></del></div>
          <div class="jt-diff__line"><strong>Added</strong><ins data-diff-added></ins></div>
        </section>

        <section data-history-panel hidden aria-labelledby="jt-history-title">
          <h4 id="jt-history-title">Draft history</h4>
          <ol class="jt-history" data-history-list></ol>
        </section>
        </div>
        <div class="jt-decision" data-decision-bar hidden>
          <p class="jt-decision__summary" data-decision-summary></p>
          <div class="jt-decision__actions">
            <button type="button" data-proposal-reject hidden>Reject</button>
            <button type="button" data-proposal-accept hidden>Accept &amp; append</button>
            <button type="button" data-edit-reject hidden>Reject</button>
            <button type="button" data-edit-accept hidden>Accept edit</button>
          </div>
        </div>
      </section>
      </div>

      <section class="jt-shell__card" aria-labelledby="jt-context-title">
        <h3 id="jt-context-title">Context and glossary</h3>
        <p class="jt-shell__notice">The message count controls the recent window scanned for names and proper nouns. Deduplicated chat and growing-draft candidates must pass the Lumiverse decision model before use; accepted and rejected verdicts are reused so unchanged chat history is not checked again across recordings. Existing rolling entries are validated once when upgraded. Card candidates are checked once for the lifetime of the chat cache, remain permanently available after approval, and do not consume rolling slots. After speech-to-text finishes, the normalization connection receives the current recording, glossary, and approved reference lists\u2014not chat messages, the draft, card text, or audio. Set the message count to 0 to stop scanning new history; set the cache limit to 0 to disable retained rolling references.</p>
        <div class="jt-form-grid">
          <label>Messages scanned for references (0\u201320, default 5)<input type="number" min="0" max="20" step="1" value="5" data-context-count></label>
          <label>Rolling name cache (0\u2013200, default 30)<input type="number" min="0" max="200" step="1" value="30" data-reference-cache-limit></label>
          <label>Capitalized occurrences before Jev (1\u20135, default 1)<input type="number" min="1" max="5" step="1" value="1" data-reference-admission-occurrences></label>
          <label>LLM provider timeout in seconds (5\u2013180, default 120)<input type="number" min="5" max="180" step="1" value="120" data-normalization-timeout><small>Limits each LLM call for normalization, edit interpretation, and grammar repair. Additional calls and time waiting for the draft may extend the total. Speech-to-text and Jev use separate limits.</small></label>
          <label><span><input type="checkbox" checked data-context-enabled> Use bounded context normalization</span></label>
          <label>Post-edit grammar repair<select data-grammar-repair-mode><option value="off">Off</option><option value="when_needed">When needed</option><option value="always">Always</option></select><small>Always applies local spacing, casing, and punctuation cleanup to the edited sentence. This setting adds an optional provider grammar check through the selected normalization connection; Off keeps all cleanup local, and every correction remains part of the proposal.</small><small class="jt-setting-warning" data-grammar-repair-warning hidden>No decision model connection is available. \u201CWhen needed\u201D needs one to decide whether an edit broke grammar, so until one is set up only the local cleanup runs. Set up a decision model in Lumiverse, or choose \u201CAlways\u201D to use the normalization connection instead.</small></label>
          <label>Normalization connection<select data-normalization-connection><option value="">Main connection</option></select></label>
          <label><span>Normalization model (optional override)</span><div data-normalization-model></div></label>
          <label>Decision model connection<select data-decision-connection><option value="">Default decision connection</option></select></label>
        </div>
        <details class="jt-proposal__details">
          <summary>Debug timing log</summary>
          <label><span><input type="checkbox" data-debug-enabled> Enable debug timing log</span></label>
          <p class="jt-shell__notice">Records backend timings and request metadata only. It never records draft text, transcripts, prompts, or provider output. The log starts fresh for each new recording, edit, send, recording undo, undo, or redo, and follow-up steps append to the same action. Drawer loads, settings changes, and glossary edits are not logged. Enable it, save settings, reproduce the action, then Refresh and Copy.</p>
          <div class="jt-actions">
            <button type="button" data-debug-refresh>Refresh log</button>
            <button type="button" data-debug-copy>Copy log</button>
            <button type="button" data-debug-clear>Clear log</button>
          </div>
          <textarea class="jt-debug-output" readonly data-debug-output rows="14" spellcheck="false" aria-label="JarvisType debug timing log"></textarea>
          <p role="status" aria-live="polite" data-debug-status></p>
        </details>
        <p role="status" aria-live="polite" data-phase4-status>Loading context and glossary settings\u2026</p>

        <h4>Personal glossary</h4>
        <label class="jt-form-grid">Search glossary<input type="search" placeholder="Search spellings, variants, forbidden words, or hints" data-glossary-search></label>
        <div class="jt-form-grid">
          <label>Canonical spelling<input type="text" maxlength="200" placeholder="Pip-Boy" data-glossary-canonical></label>
          <label>Heard-as variants, comma separated<input type="text" maxlength="1000" placeholder="pip boy, Pipboy" data-glossary-variants></label>
          <label>Never transcribe as, comma separated<input type="text" maxlength="1000" placeholder="Alice, Alyce" data-glossary-forbidden></label>
          <label>Optional reference or hint<input type="text" maxlength="500" placeholder="Fallout wrist device" data-glossary-hint></label>
          <label>Default glossary scope<select data-glossary-default-scope><option value="local">This chat</option><option value="global">All chats</option></select></label>
          <label><span><input type="checkbox" data-glossary-global> Use this entry in all chats</span></label>
          <small data-glossary-scope-notice hidden>Select a chat to create a chat-specific glossary entry. New entries created here are global.</small>
        </div>
        <div class="jt-actions">
          <button type="button" data-glossary-save>Add entry</button>
          <button type="button" data-glossary-cancel hidden>Cancel edit</button>
          <button type="button" data-glossary-undo disabled>Undo glossary change</button>
        </div>
        <div class="jt-glossary" data-glossary-list></div>
      </section>
    </main>
  `;
}
function requireElement(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`JarvisType shell is missing ${selector}`);
  return element;
}
export {
  COMMAND_DETAILS,
  COMMAND_GROUPS,
  JARVISTYPE_ICON_SVG,
  setup
};
