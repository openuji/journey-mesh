/** A JSON copy of `value` with machine-specific paths and timestamps replaced by stable placeholders. */
export function normalized(value: unknown, replacements: readonly (readonly [string, string])[]): unknown {
  let text = JSON.stringify(value) ?? "null";
  for (const [from, to] of [...replacements].sort(([a], [b]) => b.length - a.length)) text = text.split(from).join(to);
  return JSON.parse(text.replace(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z/g, "<time>")) as unknown;
}

/** The value a piece of work returns, or the message it fails with; aggregate failures keep their parts. */
export async function outcome(work: () => unknown): Promise<{ value: unknown } | { error: unknown }> {
  try { return { value: JSON.parse(JSON.stringify(await work()) ?? "null") as unknown }; }
  catch (error) { return { error: failure(error) }; }
}

function failure(error: unknown): unknown {
  if (error instanceof AggregateError) return { message: error.message, errors: error.errors.map(failure) };
  return error instanceof Error ? error.message : String(error);
}
