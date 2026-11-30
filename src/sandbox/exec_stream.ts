import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_STDOUT_BYTES,
  DEFAULT_SESSION_ID,
  ROUTES,
} from "../constants.js";
import { InvalidArgumentError, TimeoutError } from "../errors.js";
import {
  StreamChannel,
  encodeBase64,
  fromWireCloseSessionResult,
  fromWireExecResult,
  fromWireStreamInputResult,
  fromWireStreamKillResult,
  fromWireStreamPollResult,
  fromWireStreamStartResult,
  validateNonNegativeInt,
  validatePositiveInt,
  validateTimeoutMs,
  type CloseSessionResult,
  type ExecOptions,
  type ExecResult,
  type RequestOptions,
  type StreamFrame,
  type StreamInputOptions,
  type StreamInputResult,
  type StreamKillOptions,
  type StreamKillResult,
  type StreamPollOptions,
  type StreamPollResult,
  type StreamShellOptions,
  type StreamStartOptions,
  type StreamStartResult,
} from "../models.js";
import {
  abortableSleep,
  fmtSandboxRoute,
  type SandboxDataOpContext,
} from "./transport.js";

export async function runSandboxShell(
  ctx: SandboxDataOpContext,
  cmd: string,
  options: ExecOptions = {},
): Promise<ExecResult> {
  const rawTimeoutMs = validateTimeoutMs(
    options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
    "timeoutMs",
  );
  const timeoutMs = rawTimeoutMs === 0 ? DEFAULT_EXEC_TIMEOUT_MS : rawTimeoutMs;
  const maxOutputBytes =
    options.maxOutputBytes !== undefined
      ? validateNonNegativeInt(options.maxOutputBytes, "maxOutputBytes")
      : DEFAULT_MAX_STDOUT_BYTES;

  const payload: Record<string, unknown> = {
    session_id: options.sessionId ?? DEFAULT_SESSION_ID,
    cmd,
    env: { ...(options.env ?? {}) },
    timeout_ms: timeoutMs,
    max_output_bytes: maxOutputBytes,
    background: Boolean(options.background ?? false),
  };
  if (options.cwd !== undefined) {
    payload["cwd"] = options.cwd;
  }
  if (options.user !== undefined) {
    payload["user"] = options.user;
  }
  if (options.stdin !== undefined) {
    payload["stdin"] =
      options.stdin instanceof Uint8Array
        ? Buffer.from(
            options.stdin.buffer,
            options.stdin.byteOffset,
            options.stdin.byteLength,
          ).toString("utf8")
        : options.stdin;
  }
  if (options.rolloutId !== undefined) {
    payload["rollout_id"] = options.rolloutId;
  }
  if (options.stepSeq !== undefined) {
    payload["step_seq"] = validateNonNegativeInt(options.stepSeq, "stepSeq");
  }
  if (options.idempotencyKey !== undefined) {
    payload["idempotency_key"] = options.idempotencyKey;
  }

  const route = fmtSandboxRoute(ROUTES.SANDBOX_EXEC, ctx.id);
  const { data, telemetry } = await ctx.requestJsonWithMeta("POST", route, {
    body: payload,
    timeoutMs,
    addTimeoutGrace: true,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireExecResult(data, telemetry);
}

export async function startSandboxStream(
  ctx: SandboxDataOpContext,
  cmd: string,
  options: StreamStartOptions = {},
): Promise<StreamStartResult> {
  const maxOutputBytes =
    options.maxOutputBytes !== undefined
      ? validateNonNegativeInt(options.maxOutputBytes, "maxOutputBytes")
      : DEFAULT_MAX_STDOUT_BYTES;

  const payload: Record<string, unknown> = {
    session_id: options.sessionId ?? DEFAULT_SESSION_ID,
    cmd,
    env: { ...(options.env ?? {}) },
    pty: Boolean(options.pty ?? false),
    max_output_bytes: maxOutputBytes,
  };
  if (options.cwd !== undefined) {
    payload["cwd"] = options.cwd;
  }
  if (options.user !== undefined) {
    payload["user"] = options.user;
  }

  const route = fmtSandboxRoute(ROUTES.SANDBOX_STREAM_START, ctx.id);
  const data = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: options.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireStreamStartResult(data);
}

export async function writeSandboxStreamInput(
  ctx: SandboxDataOpContext,
  streamId: string,
  data: Uint8Array | string = "",
  eofOrOptions: boolean | StreamInputOptions = {},
): Promise<StreamInputResult> {
  const opts: StreamInputOptions =
    typeof eofOrOptions === "boolean" ? { eof: eofOrOptions } : eofOrOptions;
  const payload: Record<string, unknown> = {
    stream_id: streamId,
    data_b64: encodeBase64(data),
    eof: Boolean(opts.eof ?? false),
  };
  const route = fmtSandboxRoute(ROUTES.SANDBOX_STREAM_INPUT, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: opts.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireStreamInputResult(resp);
}

export async function pollSandboxStream(
  ctx: SandboxDataOpContext,
  streamId: string,
  options: StreamPollOptions = {},
): Promise<StreamPollResult> {
  const payload: Record<string, unknown> = { stream_id: streamId };
  if (options.afterSeq !== undefined) {
    payload["after_seq"] = validateNonNegativeInt(options.afterSeq, "afterSeq");
  }
  if (options.waitMs !== undefined) {
    payload["wait_ms"] = validateTimeoutMs(options.waitMs, "waitMs");
  }

  const effectiveTimeoutMs =
    options.timeoutMs ?? (options.waitMs !== undefined ? options.waitMs : undefined);

  const route = fmtSandboxRoute(ROUTES.SANDBOX_STREAM_POLL, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: effectiveTimeoutMs,
    addTimeoutGrace: effectiveTimeoutMs !== undefined,
    defaultEdgeId: ctx.edgeId,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireStreamPollResult(resp);
}

export async function killSandboxStream(
  ctx: SandboxDataOpContext,
  streamId: string,
  signalOrOptions: number | StreamKillOptions = {},
): Promise<StreamKillResult> {
  if (!streamId || streamId.trim().length === 0) {
    throw new InvalidArgumentError("streamId must not be empty");
  }
  const opts: StreamKillOptions =
    typeof signalOrOptions === "number" ? { killSignal: signalOrOptions } : signalOrOptions;
  const sig = validatePositiveInt(opts.killSignal ?? 9, "killSignal");

  const payload: Record<string, unknown> = {
    stream_id: streamId,
    signal: sig,
  };
  const route = fmtSandboxRoute(ROUTES.SANDBOX_STREAM_KILL, ctx.id);
  const resp = await ctx.transport.requestJson("POST", route, {
    body: payload,
    timeoutMs: opts.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: opts.signal,
    maxRetries: opts.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireStreamKillResult(resp);
}

export async function* streamSandboxShell(
  ctx: SandboxDataOpContext,
  cmd: string,
  options: StreamShellOptions = {},
): AsyncGenerator<StreamFrame, void, void> {
  const started = await startSandboxStream(ctx, cmd, {
    sessionId: options.sessionId,
    cwd: options.cwd,
    env: options.env,
    user: options.user,
    pty: options.pty,
    maxOutputBytes: options.maxOutputBytes,
    signal: options.signal,
    maxRetries: options.maxRetries,
  });

  const killOnCancel = options.killOnCancel ?? true;
  let completed = false;

  try {
    if (options.stdin !== undefined) {
      await writeSandboxStreamInput(ctx, started.streamId, options.stdin, {
        eof: options.stdinEof ?? true,
        signal: options.signal,
        maxRetries: options.maxRetries,
      });
    }

    const totalTimeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    const deadline =
      totalTimeoutMs > 0 ? Date.now() + validateTimeoutMs(totalTimeoutMs, "timeoutMs") : null;
    const waitMs = options.waitMs ?? 500;
    const pollIntervalMs = options.pollIntervalMs ?? 10;
    let lastSeq: number | undefined;

    while (true) {
      if (options.signal?.aborted) {
        throw (
          options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
        );
      }
      if (deadline !== null && Date.now() >= deadline) {
        throw new TimeoutError(
          `stream '${started.streamId}' exceeded timeout of ${totalTimeoutMs}ms`,
          { statusCode: 504, edgeId: ctx.edgeId },
        );
      }

      const remainingWaitMs =
        deadline !== null ? Math.max(1, Math.min(waitMs, deadline - Date.now())) : waitMs;

      const batch = await pollSandboxStream(ctx, started.streamId, {
        afterSeq: lastSeq,
        waitMs: remainingWaitMs,
        signal: options.signal,
        maxRetries: options.maxRetries,
      });

      let sawExit = false;
      for (const frame of batch.frames) {
        if (lastSeq !== undefined && frame.seq <= lastSeq) {
          continue;
        }
        lastSeq = frame.seq;
        if (frame.channel === StreamChannel.EXIT) {
          sawExit = true;
        }
        yield frame;
      }

      if (batch.done || sawExit) {
        completed = true;
        break;
      }
      if (batch.frames.length === 0 && pollIntervalMs > 0) {
        const sleepMs =
          deadline !== null
            ? Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()))
            : pollIntervalMs;
        if (deadline !== null && sleepMs <= 0) {
          throw new TimeoutError(
            `stream '${started.streamId}' exceeded timeout of ${totalTimeoutMs}ms`,
            { statusCode: 504, edgeId: ctx.edgeId },
          );
        }
        await abortableSleep(sleepMs, options.signal);
      }
    }
  } finally {
    if (killOnCancel && !completed) {
      try {
        await killSandboxStream(ctx, started.streamId, { killSignal: 9, maxRetries: 0 });
      } catch {
        // Best-effort cleanup on early cancel/timeout.
      }
    }
  }
}

export async function closeSandboxSession(
  ctx: SandboxDataOpContext,
  sessionId: string,
  options?: RequestOptions,
): Promise<CloseSessionResult> {
  const route = fmtSandboxRoute(ROUTES.SANDBOX_SESSION_CLOSE, ctx.id, {
    session_id: sessionId,
  });
  const resp = await ctx.transport.requestJson("POST", route, {
    body: {},
    timeoutMs: options?.timeoutMs,
    defaultEdgeId: ctx.edgeId,
    signal: options?.signal,
    maxRetries: options?.maxRetries,
  });
  ctx.noteActiveDataOp();
  return fromWireCloseSessionResult(resp);
}
