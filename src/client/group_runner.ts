import { DEFAULT_CREATE_TIMEOUT_MS, DEFAULT_GROUP_CONCURRENCY } from "../constants.js";
import { InvalidArgumentError } from "../errors.js";
import {
  validateNonNegativeInt,
  validateTimeoutMs,
  type RequestOptions,
  type SandboxGroupOptions,
  type SandboxRunArgs,
} from "../models.js";
import { SandboxGroup, type Sandbox } from "../sandbox.js";

export async function runGroupBatch<TArgs extends SandboxRunArgs>(
  args: TArgs | readonly TArgs[] | undefined,
  countOrOptions: number | SandboxGroupOptions | undefined,
  extraOptions: SandboxGroupOptions | undefined,
  createOne: (
    payload: Record<string, unknown>,
    timeoutMs: number,
    options?: RequestOptions,
  ) => Promise<Sandbox>,
  buildPayload: (
    item: TArgs | undefined,
    timeoutMs: number,
    groupOpts: SandboxGroupOptions,
  ) => Record<string, unknown>,
): Promise<SandboxGroup> {
  const opts: SandboxGroupOptions =
    typeof countOrOptions === "number"
      ? { ...(extraOptions ?? {}), count: countOrOptions }
      : { ...(countOrOptions ?? {}), ...(extraOptions ?? {}) };

  const timeoutMs = validateTimeoutMs(
    opts.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
    "timeoutMs",
  );
  const concurrency = Math.max(
    1,
    opts.concurrency !== undefined
      ? validateNonNegativeInt(opts.concurrency, "concurrency") || 1
      : DEFAULT_GROUP_CONCURRENCY,
  );
  const cleanupOnError = opts.cleanupOnError ?? true;

  let payloads: Record<string, unknown>[];
  if (Array.isArray(args)) {
    if (opts.count !== undefined) {
      const countVal = validateNonNegativeInt(opts.count, "count");
      if (countVal !== args.length) {
        throw new InvalidArgumentError(
          `count (${countVal}) must match args.length (${args.length}) when args is an array`,
        );
      }
    }
    payloads = args.map((item) => buildPayload(item, timeoutMs, opts));
  } else {
    if (opts.count === undefined) {
      throw new InvalidArgumentError(
        "count is required when args is a single object or undefined",
      );
    }
    const countVal = validateNonNegativeInt(opts.count, "count");
    const validated = buildPayload(args as TArgs | undefined, timeoutMs, opts);
    payloads = Array.from({ length: countVal }, () => validated);
  }

  if (payloads.length === 0) {
    return new SandboxGroup();
  }

  const groupAbort = new AbortController();
  const onCallerAbort = () => {
    groupAbort.abort(opts.signal?.reason);
  };
  if (opts.signal) {
    if (opts.signal.aborted) {
      throw opts.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    opts.signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  const created: (Sandbox | undefined)[] = new Array(payloads.length).fill(undefined);
  let firstError: unknown = undefined;
  let hasError = false;
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (hasError || groupAbort.signal.aborted) {
        return;
      }
      const idx = nextIndex;
      if (idx >= payloads.length) {
        return;
      }
      nextIndex += 1;

      try {
        const sbx = await createOne(payloads[idx]!, timeoutMs, {
          signal: groupAbort.signal,
          maxRetries: opts.maxRetries,
        });
        created[idx] = sbx;
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
          groupAbort.abort(err);
        }
        return;
      }
    }
  };

  try {
    const workerCount = Math.min(concurrency, payloads.length);
    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(runWorker());
    }
    await Promise.allSettled(workers);

    if (hasError) {
      if (cleanupOnError) {
        const survivors = created.filter((s): s is Sandbox => s !== undefined);
        if (survivors.length > 0) {
          try {
            await new SandboxGroup(...survivors).stopAll({ concurrency });
          } catch {
            // Preserve the original creation error during rollback.
          }
        }
      }
      throw firstError;
    }

    return new SandboxGroup(...(created as Sandbox[]));
  } finally {
    opts.signal?.removeEventListener("abort", onCallerAbort);
  }
}
