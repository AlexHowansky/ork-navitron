// Structured logger: one JSON object per line on stdout (stderr for errors).

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[(process.env.LOG_LEVEL || "info").toLowerCase()] ??
  LEVELS.info;

function write(level, message, context) {
  if (LEVELS[level] < threshold) return;
  const entry = { time: new Date().toISOString(), level, message };
  if (context) {
    for (const [k, v] of Object.entries(context)) {
      entry[k] = v instanceof Error
        ? { name: v.name, message: v.message, stack: v.stack }
        : v;
    }
  }
  const line = JSON.stringify(entry);
  if (LEVELS[level] >= LEVELS.error) console.error(line);
  else console.log(line);
}

export const log = {
  debug: (message, context) => write("debug", message, context),
  info: (message, context) => write("info", message, context),
  warn: (message, context) => write("warn", message, context),
  error: (message, context) => write("error", message, context),
};
