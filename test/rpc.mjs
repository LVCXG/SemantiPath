import { callCore } from "../src/core/bridge.js";
console.log(JSON.stringify(await callCore(process.argv[2], process.argv[3] ? JSON.parse(process.argv[3]) : {})));
