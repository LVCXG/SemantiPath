import readline from "node:readline";
import { execute } from "./operations.js";

// The Windows controller serializes callers onto this one worker process.
for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try {
    request = JSON.parse(line);
    const result = execute(request.method, request.params);
    process.stdout.write(JSON.stringify({ id: request.id, result }) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ id: request?.id ?? null, error: { message: error.message } }) + "\n");
  }
}
