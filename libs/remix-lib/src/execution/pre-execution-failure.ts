/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
// In-process provenance only: provider strings/JSON cannot invent this proof.
// Mark only rejection before the local VM execution call, never its catch path.
const vmPreExecutionFailures = new WeakSet<Error>()
export function markVMPreExecutionFailure (error: unknown): Error {
  const failure = error instanceof Error ? error : new Error(String(error))
  vmPreExecutionFailures.add(failure)
  return failure
}
export function takeVMPreExecutionFailure (error: unknown): boolean {
  return error instanceof Error && vmPreExecutionFailures.delete(error)
}
