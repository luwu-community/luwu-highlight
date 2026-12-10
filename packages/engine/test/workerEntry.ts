// Worker entry for test/workerSmoke.ts: the stock shim on the landed JS provider.
import { attachEngineWorker, type WorkerScopeLike } from "../src/worker.ts";
import { stockGrammar } from "./env.ts";

attachEngineWorker(self as unknown as WorkerScopeLike, () => stockGrammar("js"));
