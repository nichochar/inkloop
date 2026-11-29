import { buildReview } from "@inkloop/interpret";
import { defaultDeps } from "./context.ts";
import { createWorker } from "./worker.ts";

const deps = defaultDeps(buildReview);

export default createWorker(() => deps);
