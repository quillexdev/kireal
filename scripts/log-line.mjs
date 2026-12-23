// The services write one JSON object for each line of their logs.

/** What a line of a log says, and the same for people to read. Lines that aren't JSON are given back as they are. */
export function readLine(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return { entry: null, text: line.slice(0, 600) };
  }
  if (entry === null || typeof entry !== "object") return { entry: null, text: line.slice(0, 600) };
  const { time = "", level, service, env, commit, msg, err, ...facts } = entry;
  const why = (error) => (error ? `${error.message}${error.cause ? ` <- ${why(error.cause)}` : ""}` : "");
  const more = Object.keys(facts).length > 0 ? JSON.stringify(facts).slice(0, 1_500) : "";
  const text = [String(time).slice(11, 19), level, msg, why(err).slice(0, 900), more].filter(Boolean).join(" ");
  return { entry, text };
}
