// What the engine needs from contract C3 (packages/textmate). States are
// hash-consed: equal states are ===, so the engine compares them by identity.

/** An opaque TextMate state (vscode-textmate StateStack). */
export type State = object;

/** For a line of WIDE_LINE_LENGTH code units or more, pairs holds triples [start, length, role] (TM sets wide). */
export interface PackedLine {
  readonly pairs: Uint32Array;
  readonly endState: State;
  readonly wide?: boolean;
}

export interface FastForwardInfo {
  readonly triggers: ReadonlySet<number>;
  /** TM extension: role of the single token of a trigger-free line; probed when absent. */
  readonly role?: number;
}

export interface RecordedLine extends PackedLine {
  /** Opaque iteration record for retokenizeLineEdited. */
  readonly record: unknown;
}

/** An edit inside one line, in UTF-16 units: [start, oldEnd) of the old text became [start, newEnd). */
export interface IntraLineEdit {
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
}

/** A resumable whole-line tokenization (exact time slicing inside a huge line). */
export interface LineJob {
  /** Runs until done or until performance.now() passes deadline; true when done. */
  step(deadline: number): boolean;
  /** The finished result; only after step returned true. */
  result(): PackedLine;
  /** Releases the job early (TM's jobs hold interpreter state). */
  cancel?(): void;
}

export interface EngineGrammar {
  readonly INITIAL: State;
  /** Grammar, provider and classifier identity, for cache keys and the ready reply. */
  readonly identity: string;
  tokenizeLinePacked(line: string, state: State): PackedLine;
  tokenizeLineStateOnly(line: string, state: State): State;
  tokenizeLineRecorded(line: string, state: State): RecordedLine;
  /** Exactly equal to tokenizeLineRecorded(newLine, the record's entering state). */
  retokenizeLineEdited(record: unknown, newLine: string, edit: IntraLineEdit): RecordedLine;
  /** Code units that could make a line anything but one token with an unchanged state; null when the state can't fast-forward. */
  fastForwardTriggers(state: State): FastForwardInfo | null;
  /** Stable small integer per distinct state within the registry; INITIAL is 0. */
  stateId(state: State): number;

  // C3 extensions (TM provides all three); the engine feature-detects them.
  /** Structured-clone safe form of a state, for state diffs; opaque to the engine. */
  serializeState?(state: State): unknown;
  /** Inverse of serializeState in another realm with the same grammar; returns the hash-consed state. */
  deserializeState?(data: unknown): State;
  /** Resumable tokenization for exact slicing inside one line. */
  tokenizeLineSliced?(line: string, state: State): LineJob;
  /** Memory held by one iteration record, in bytes, for the engine's record budget. */
  recordBytes?(record: unknown): number;
}
