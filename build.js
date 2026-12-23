'use strict';

// Builds everything in device/ from the sources:
//
//   LettingGo.js      rules.js and letting_go.js joined into one script
//   LettingGo.maxpat  the patch, with that script embedded in its [v8] object
//   LettingGo.amxd    the same patch as a Max Audio Effect, ready for Live
//
//   node build.js      (or: npm run build)
//
// The tests fail if the files in device/ are older than their sources.
//
// For looking into what the device does inside Live there is a trace build:
//
//   node build.js --trace
//
// It writes trace/LettingGo.amxd and leaves device/ alone. That device scans
// once as soon as it is dropped on a track (a scan changes nothing), and
// appends one line of JSON to trace/scan.jsonl for every scan, every pick in
// the list and every "Let go": what Live reported, what was listed, and what
// was removed. The trace/ folder is ignored by git, because the device in it
// holds the path of this folder on your machine.
//
// The trace build can also be driven from a shell, for when Live's window is
// out of reach: see remoteControl() below and trace_send.js.

const fs = require('node:fs');
const path = require('node:path');
const patch = require('./patch.js');

const DEVICE_DIR = path.join(__dirname, 'device');
const TRACE_DIR = path.join(__dirname, 'trace');
const TRACE_FILE = path.join(TRACE_DIR, 'scan.jsonl');
const COMMANDS_FILE = path.join(TRACE_DIR, 'commands.txt');

/**
 * The remote control of the trace build, for when Live's window is out of
 * reach. Commands are lines of JSON appended to trace/commands.txt (by
 * trace_send.js). The device runs the new ones whenever Live reports that
 * Draw Mode (the B key), MIDI Arrangement Overdub or the launch quantization
 * was switched in the Options menu, which needs neither the mouse nor Live's
 * audio engine. Each answer is a line in the trace file.
 *
 *   ["scan"]  ["letgo"]  ["report"]  ["pick", row]  ["setting", name, value]
 *   ["ui", "lg_view", 1]   a message to a control of the device, by its name
 *   ["get", path, property]   ["count", path, property]   ["info", path]
 *   ["set", path, property, ...values]   ["call", path, method, ...arguments]
 *
 * `path` is a Live API path such as "live_set tracks 0".
 */
function remoteControl(file) {
  return [
    '',
    '// ===== trace build: remote control =====',
    'outlets = 3;',
    `var LG_COMMANDS_FILE = ${JSON.stringify(file)};`,
    'var lgRemoteDone = -1;',
    'var lgRemoteWatch = [];',
    'var lgRemoteApi = null;',
    'var lgPatcher = this.patcher;',
    '',
    'function lgRemoteRead() {',
    '    var out = [];',
    '    var f, line, parsed;',
    '    try {',
    "        f = new File(LG_COMMANDS_FILE, 'read');",
    "        if (!f.isopen) { LG_TRACE({ event: 'remote-error', message: 'cannot open the commands file' }); return out; }",
    '        while (f.position < f.eof) {',
    '            line = f.readline(4000);',
    '            if (line === null || line === undefined) { break; }',
    '            try {',
    '                parsed = JSON.parse(String(line));',
    '                if (parsed && parsed.length) { out.push(parsed); }',
    '            } catch (e) { /* not a command */ }',
    '        }',
    '        f.close();',
    '    } catch (e2) {',
    "        LG_TRACE({ event: 'remote-error', message: String(e2) });",
    '    }',
    '    return out;',
    '}',
    '',
    '// Called once the device is ready. Commands already in the file are old.',
    'function LG_READY() {',
    '    lgRemoteDone = lgRemoteRead().length;',
    "    lgRemoteObserve('live_set view', 'draw_mode');",
    "    lgRemoteObserve('live_set', 'arrangement_overdub');",
    "    lgRemoteObserve('live_set', 'clip_trigger_quantization');",
    "    LG_TRACE({ event: 'remote-ready', skipped: lgRemoteDone });",
    '}',
    '',
    '// Any of these switches in Live makes the device look for new commands.',
    'function lgRemoteObserve(path, property) {',
    '    var api;',
    '    try {',
    '        api = new LiveAPI(function (args) {',
    "            outlet(2, 'bang');",
    '        }, path);',
    '        api.property = property;',
    '        lgRemoteWatch.push(api);',
    '    } catch (e) {',
    "        LG_TRACE({ event: 'remote-error', message: String(e) });",
    '    }',
    '}',
    '',
    'function lgRemoteRun(a, index) {',
    "    var out = { event: 'remote', index: index, command: a };",
    '    var command = String(a[0]);',
    '    var api;',
    '    try {',
    "        if (command === 'scan') { scan(); }",
    "        else if (command === 'letgo') { letgo(); }",
    "        else if (command === 'report') { report(); }",
    "        else if (command === 'pick') { pick(a[1]); }",
    "        else if (command === 'setting') { setting(a[1], a[2]); }",
    "        else if (command === 'ui') { api = lgPatcher.getnamed(String(a[1])); api.message.apply(api, a.slice(2)); out.result = 'sent'; }",
    '        else {',
    '            // One object for every command: an object per command stays behind,',
    "            // following its path, and fills Live's log with errors when the set changes.",
    "            if (!lgRemoteApi) { lgRemoteApi = new LiveAPI('live_set'); }",
    '            api = lgRemoteApi;',
    '            api.goto(String(a[1]));',
    '            out.id = api.id;',
    "            if (command === 'get') { out.result = api.get(String(a[2])); }",
    "            else if (command === 'count') { out.result = api.getcount(String(a[2])); }",
    "            else if (command === 'info') { out.result = api.info; }",
    "            else if (command === 'set') { out.result = api.set.apply(api, a.slice(2)); }",
    "            else if (command === 'call') { out.result = api.call.apply(api, a.slice(2)); }",
    "            else { out.error = 'unknown command'; }",
    '        }',
    '    } catch (e) {',
    '        out.error = String(e);',
    '    }',
    "    try { if (lgRemoteApi) { lgRemoteApi.goto('live_set'); } } catch (e3) { /* nothing to do */ }",
    '    LG_TRACE(out);',
    '}',
    '',
    '// The third outlet comes back here through [deferlow].',
    'function runremote() {',
    '    var all, i;',
    '    if (lgRemoteDone < 0) { return; }',
    '    all = lgRemoteRead();',
    "    if (all.length !== lgRemoteDone) { LG_TRACE({ event: 'remote-run', lines: all.length, done: lgRemoteDone }); }",
    '    for (i = lgRemoteDone; i < all.length; i++) {',
    '        lgRemoteDone = i + 1;',
    '        lgRemoteRun(all[i], i);',
    '    }',
    '}',
    '',
  ];
}

/** The extra script of the trace build: LG_TRACE appends a line to `file`. */
function tracer(file) {
  return [
    '// ===== trace build: writes what the device does to a file =====',
    `var LG_TRACE_FILE = ${JSON.stringify(file)};`,
    '// Max cuts a string off at 32767 characters, so a long line goes in pieces.',
    'function LG_TRACE(event) {',
    '    var f, text, i;',
    '    event.t = new Date().getTime();',
    '    try {',
    "        f = new File(LG_TRACE_FILE, 'write', 'TEXT');",
    "        if (!f.isopen) { post('Letting Go: cannot open ' + LG_TRACE_FILE + '\\n'); return; }",
    '        f.position = f.eof;',
    '        text = JSON.stringify(event);',
    '        for (i = 0; i < text.length; i += 8000) { f.writestring(text.substr(i, 8000)); }',
    "        f.writestring('\\n');",
    '        f.close();',
    '    } catch (e) {',
    "        post('Letting Go: trace failed: ' + e + '\\n');",
    '    }',
    '}',
    '',
  ];
}

function bundle({ trace = null, commands = null } = {}) {
  const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8').trimEnd();
  return [
    '// Letting Go: the script for the [v8] object in LettingGo.amxd.',
    '// Built by build.js from rules.js and letting_go.js. Do not edit this',
    '// file: change those and run `npm run build`.',
    '',
    ...(trace ? tracer(trace) : []),
    '// ===== rules.js =====',
    read('rules.js'),
    '',
    '// ===== letting_go.js =====',
    read('letting_go.js'),
    ...(trace && commands ? remoteControl(commands) : []),
    '',
  ].join('\n');
}

/** Every built file: { 'LettingGo.js': contents, ... }. */
function outputs(options = {}) {
  const script = bundle(options);
  const wiring = { remote: !!(options.trace && options.commands) };
  return {
    'LettingGo.js': Buffer.from(script, 'utf8'),
    'LettingGo.maxpat': Buffer.from(patch.maxpat(script, wiring), 'utf8'),
    'LettingGo.amxd': patch.amxd(script, wiring),
  };
}

if (require.main === module) {
  if (process.argv.includes('--trace')) {
    fs.mkdirSync(TRACE_DIR, { recursive: true });
    if (!fs.existsSync(TRACE_FILE)) fs.writeFileSync(TRACE_FILE, '');
    if (!fs.existsSync(COMMANDS_FILE)) fs.writeFileSync(COMMANDS_FILE, '');
    const device = outputs({ trace: TRACE_FILE, commands: COMMANDS_FILE })['LettingGo.amxd'];
    fs.writeFileSync(path.join(TRACE_DIR, 'LettingGo.amxd'), device);
    console.log(`wrote trace/LettingGo.amxd (${device.length} bytes)`);
    console.log(`TRACE BUILD: it scans when loaded and writes to ${TRACE_FILE}`);
  } else {
    fs.mkdirSync(DEVICE_DIR, { recursive: true });
    for (const [name, contents] of Object.entries(outputs())) {
      fs.writeFileSync(path.join(DEVICE_DIR, name), contents);
      console.log(`wrote device/${name} (${contents.length} bytes)`);
    }
  }
}

module.exports = { bundle, outputs, DEVICE_DIR, TRACE_DIR, TRACE_FILE, COMMANDS_FILE };
