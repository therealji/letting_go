'use strict';

// Queues commands for the trace build of Letting Go running in Live (see
// remoteControl() in build.js). Each argument is one command, written as
// JSON or as plain words:
//
//   node trace_send.js scan
//   node trace_send.js '["get", "live_set tracks 0", "name"]' '["set", "live_set tracks 0", "arm", 0]'
//
// The device runs what is queued the next time Draw Mode is switched in Live
// (Options menu, or the B key). The answers are lines in trace/scan.jsonl.

const fs = require('node:fs');
const { COMMANDS_FILE } = require('./build.js');

function queue(commands) {
  const lines = commands.map((command) => `${JSON.stringify(command)}\n`).join('');
  fs.appendFileSync(COMMANDS_FILE, lines);
  return fs.readFileSync(COMMANDS_FILE, 'utf8').split('\n').filter(Boolean).length;
}

if (require.main === module) {
  const commands = process.argv.slice(2).map((arg) => (arg.trim().startsWith('[') ? JSON.parse(arg) : [arg]));
  if (!commands.length) {
    console.error('usage: node trace_send.js <command>...');
    process.exit(1);
  }
  console.log(`${commands.length} queued, ${queue(commands)} in the file`);
}

module.exports = { queue };
