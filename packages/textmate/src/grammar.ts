// The C3 grammar object over the vendored interpreter, and the registry wrapper both entries share.
import { Registry as VtmRegistry, INITIAL as VTM_INITIAL } from "../vendor/vscode-textmate/src/main";
import type { Grammar, HlPackSink, StateStackImpl } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { IGrammarCore, IRawTheme, IRegistry, ITokenizeLineResult, LineJob, PackedLine, PackSink, RegistryOptions, StateStack } from "./api";
import { deserializeState, serializeState, sliceLine } from "./extensions";
import { ROLE_CLASSIFIER_VERSION } from "./roles";

export const INITIAL: StateStack = VTM_INITIAL as unknown as StateStack;

/** Reused output buffer for the per-line APIs; each call copies out exactly its own spans. */
export const SINK: HlPackSink = { buf: new Uint32Array(4096), n: 0, wide: false };

export function takeSink(): { pairs: Uint32Array; wide: boolean } {
	const pairs = SINK.buf.slice(0, SINK.n);
	const wide = SINK.wide;
	SINK.n = 0;
	return { pairs, wide };
}

export class HlGrammarCore implements IGrammarCore {
	readonly roleClassifierVersion = ROLE_CLASSIFIER_VERSION;

	constructor(protected readonly _g: Grammar) { }

	tokenizeLine(lineText: string, prevState: StateStack | null, timeLimit = 0): ITokenizeLineResult {
		return this._g.tokenizeLine(lineText, prevState as unknown as StateStackImpl | null, timeLimit) as unknown as ITokenizeLineResult;
	}

	tokenizeLinePacked(lineText: string, prevState: StateStack | null): PackedLine {
		SINK.n = 0;
		const endState = this._g.tokenizeLineRolesInto(lineText, prevState as unknown as StateStackImpl | null, SINK) as unknown as StateStack;
		const { pairs, wide } = takeSink();
		return { pairs, wide, endState };
	}

	tokenizeLinePackedInto(lineText: string, prevState: StateStack | null, sink: PackSink): StateStack {
		return this._g.tokenizeLineRolesInto(lineText, prevState as unknown as StateStackImpl | null, sink) as unknown as StateStack;
	}

	tokenizeLineStateOnly(lineText: string, prevState: StateStack | null): StateStack {
		return this._g.tokenizeLineStateOnly(lineText, prevState as unknown as StateStackImpl | null) as unknown as StateStack;
	}

	stateId(state: StateStack): number {
		return state === INITIAL ? 0 : (state as unknown as StateStackImpl).hlId;
	}

	tokenizeLineSliced(lineText: string, prevState: StateStack | null): LineJob {
		return sliceLine(this._g, lineText, prevState);
	}

	serializeState(state: StateStack): unknown {
		return serializeState(state);
	}

	deserializeState(data: unknown): StateStack {
		return deserializeState(this._g, data);
	}
}

export class RegistryBase<G extends IGrammarCore> implements IRegistry<G> {
	private readonly _r: VtmRegistry;
	private readonly _wrapped = new Map<Grammar, G>();

	constructor(options: RegistryOptions, private readonly _wrap: (g: Grammar) => G) {
		this._r = new VtmRegistry(options as unknown as ConstructorParameters<typeof VtmRegistry>[0]);
	}

	async loadGrammar(initialScopeName: string): Promise<G | null> {
		const g = (await this._r.loadGrammar(initialScopeName)) as unknown as Grammar | null;
		if (g === null) return null;
		let w = this._wrapped.get(g);
		if (w === undefined) {
			w = this._wrap(g);
			this._wrapped.set(g, w);
		}
		return w;
	}

	setTheme(theme: IRawTheme, colorMap?: string[]): void {
		this._r.setTheme(theme as unknown as Parameters<VtmRegistry["setTheme"]>[0], colorMap);
	}

	getColorMap(): string[] {
		return this._r.getColorMap();
	}

	dispose(): void {
		this._r.dispose();
	}
}
