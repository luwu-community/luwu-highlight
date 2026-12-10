// The frame-reference API's table: scope paths as small integers, one id per distinct path, so a token's scope list
// is read as one id and its parents, in time and memory linear in the line's depth.
import type { ScopeStack } from "../vendor/vscode-textmate/src/theme";
import type { ScopeTable } from "./api";

export class ScopeTableImpl implements ScopeTable {
	private _parents = new Int32Array(64);
	private readonly _names: string[] = [];
	/** Ids of the paths one scope longer than each id, by their last scope; paths of one scope are in _roots. */
	private readonly _children: (Map<string, number> | undefined)[] = [];
	private readonly _roots = new Map<string, number>();
	/** The id of each path object already met, so a path met again costs one lookup. */
	private readonly _known = new WeakMap<ScopeStack, number>();

	get size(): number {
		return this._names.length;
	}

	parent(id: number): number {
		this._check(id);
		return this._parents[id]!;
	}

	scopeName(id: number): string {
		this._check(id);
		return this._names[id]!;
	}

	/** The id of a path, giving ids to it and the paths above it, root first, without recursion. */
	idOf(path: ScopeStack): number {
		const known = this._known.get(path);
		if (known !== undefined) return known;
		const unknown: ScopeStack[] = [];
		let id = -1;
		for (let at: ScopeStack | null = path; at !== null; at = at.parent) {
			const found = this._known.get(at);
			if (found !== undefined) {
				id = found;
				break;
			}
			unknown.push(at);
		}
		for (let i = unknown.length - 1; i >= 0; i--) {
			const at = unknown[i]!;
			id = this._child(id, at.scopeName);
			this._known.set(at, id);
		}
		return id;
	}

	private _child(parent: number, name: string): number {
		let children = parent < 0 ? this._roots : this._children[parent];
		if (children === undefined) children = this._children[parent] = new Map();
		let id = children.get(name);
		if (id === undefined) {
			id = this._names.length;
			if (id === this._parents.length) {
				const grown = new Int32Array(id * 2);
				grown.set(this._parents);
				this._parents = grown;
			}
			this._parents[id] = parent;
			this._names.push(name);
			children.set(name, id);
		}
		return id;
	}

	private _check(id: number): void {
		if (!Number.isInteger(id) || id < 0 || id >= this._names.length) throw new RangeError(`HL_SCOPE_ID: this table has no scope path ${id}`);
	}
}
