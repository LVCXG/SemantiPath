#!/usr/bin/env node
import { rewriteFileToolInput } from "./path-map.js";
import { adaptHostEvent, HOST_PROFILES } from "./profiles.js";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

try {
  const output = adaptHostEvent(HOST_PROFILES.codebuddyCli, JSON.parse(raw), rewriteFileToolInput);
  if (output) process.stdout.write(JSON.stringify(output));
} catch (error) {
  process.stderr.write("SemantiPath hook: " + error.message + "\n");
}
