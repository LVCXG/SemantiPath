import { adaptHostEvent, HOST_PROFILES } from "./profiles.js";
import { rewriteFileToolInput } from "./path-map.js";

// Pass the WorkBuddy Enterprise SDK's PreToolUse input object to this function.
// Returning null means this adapter did not match the event/tool schema.
export function onPreToolUse(input) {
  return adaptHostEvent(HOST_PROFILES.workbuddy, input, rewriteFileToolInput);
}
