'use strict';

// Tests for the device itself: the generated patch (device/LettingGo.maxpat),
// what happens when it is run in a mini Max against a fake Live, and the
// .amxd file. None of this needs Live or Max. What only Live can show is
// listed at the end of this file.

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { outputs, bundle, DEVICE_DIR, TRACE_DIR, TRACE_FILE } = require('../build.js');
const patch = require('../patch.js');
const { FakeLive } = require('./fake_live.js');
const { MiniMax, atoms } = require('./mini_max.js');
const { track, group, ret, on, off } = require('./helpers.js');

const BLANK_DEVICE = '/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Misc/Max Devices/Max Audio Effect.amxd';

const onDisk = (name) => fs.readFileSync(path.join(DEVICE_DIR, name));
const patcher = () => JSON.parse(onDisk('LettingGo.maxpat').toString('utf8')).patcher;
const boxesOf = (p) => p.boxes.map((entry) => entry.box);
const firstWord = (box) => (box.maxclass === 'newobj' ? atoms(box.text)[0] : box.maxclass);

const ALL_ON = { devices: true, tracks: true, returns: true, scenes: true, clips: true, lockMarker: '*' };

const lives = [];
const maxes = [];

afterEach(() => {
  for (const max of maxes.splice(0)) {
    assert.deepEqual(max.notUnderstood, [], 'an object in the patch got a message it does not understand');
  }
  for (const live of lives.splice(0)) {
    assert.deepEqual(live.violations, [], 'the device broke one of Live\'s rules');
  }
});

const messy = () => ({
  tracks: [
    track('Bass', {
      clips: 2, sends: [0.4, 0],
      devices: [off('EQ Eight', { automation: 1, id: 'automated' }), off('Utility', { id: 'utility' }), on('Saturator')],
    }),
    group('Drums', [track('Kick', { clips: 1 }), track('Spare')]),
    track('Idea', { id: 'idea' }),
  ],
  returns: [ret('Reverb'), ret('Delay')],
  scenes: 4,
});

/** The device as built, loaded into a fake set. */
function device(set = messy(), { stored, controlsSpeak, source = patcher(), globals } = {}) {
  const live = new FakeLive();
  lives.push(live);
  live.load(set);
  const max = new MiniMax(source, live, { stored, globals });
  maxes.push(max);
  max.load({ controlsSpeak });
  const report = () => {
    max.click(max.ofClass('message').find((box) => box.text === 'report'));
    const line = live.console[live.console.length - 1];
    return JSON.parse(line.replace(/^Letting Go: /, ''));
  };
  return { live, max, report, status: () => max.shown('lg_status'), rows: () => max.rows('lg_list') };
}

describe('the files in device/', () => {
  it('are built from the current sources', () => {
    for (const [name, contents] of Object.entries(outputs())) {
      assert.ok(fs.existsSync(path.join(DEVICE_DIR, name)), `device/${name} is missing: run \`npm run build\``);
      assert.ok(onDisk(name).equals(contents), `device/${name} is stale: run \`npm run build\``);
    }
  });

  it('carry the whole script inside the patch, so the device is one file', () => {
    const scripts = boxesOf(patcher()).filter((box) => firstWord(box) === 'v8');
    assert.equal(scripts.length, 1);
    assert.match(scripts[0].text, /@embed 1/);
    assert.equal(scripts[0].textfile.embed, 1);
    assert.equal(scripts[0].textfile.text, bundle());
    assert.equal(scripts[0].numoutlets, 2, 'one outlet for the status line, one for the list');
  });

  it('hold no trace code and no path from the machine they were built on', () => {
    for (const name of Object.keys(outputs())) {
      const text = onDisk(name).toString('latin1');
      assert.equal(text.includes('LG_TRACE_FILE'), false, `${name} is a trace build`);
      assert.equal(/\/Users\/|\/home\/|[A-Z]:\\\\/.test(text), false, `${name} holds a path`);
    }
  });
});

describe('LettingGo.maxpat', () => {
  it('has a switch for each kind of dead weight, all on to begin with', () => {
    const boxes = boxesOf(patcher());
    assert.deepEqual(patch.SWITCHES.map((control) => control.name), ['devices', 'tracks', 'returns', 'scenes', 'clips']);
    for (const control of patch.SWITCHES) {
      const box = boxes.find((candidate) => candidate.varname === `lg_${control.name}`);
      assert.ok(box, control.name);
      assert.equal(box.maxclass, 'live.text');
      assert.equal(box.mode, 1, 'a switch that stays down, not a button');
      const saved = box.saved_attribute_attributes.valueof;
      assert.deepEqual(saved.parameter_enum, ['off', 'on']);
      assert.deepEqual([saved.parameter_initial_enable, saved.parameter_initial], [1, [1]]);
      assert.equal(saved.parameter_invisible, 1, 'saved with the set, not automated');
    }
  });

  it('gives muted clips a switch of their own, a row wide, above the lock menu', () => {
    const boxes = boxesOf(patcher());
    const named = (name) => boxes.find((candidate) => candidate.varname === `lg_${name}`);
    assert.equal(named('clips').text, 'Muted clips');
    assert.equal(named('clips').texton, 'Muted clips');
    const [x, y, width, height] = named('clips').presentation_rect;
    const [left, , , ] = named('devices').presentation_rect;
    const [right, , rightWidth] = named('tracks').presentation_rect;
    assert.deepEqual([x, x + width], [left, right + rightWidth]);
    assert.ok(y + height <= named('lock').presentation_rect[1]);
    assert.ok(y >= named('scenes').presentation_rect[1] + named('scenes').presentation_rect[3]);
  });

  it('has the lock menu, the tab for the two lists, and two buttons', () => {
    const boxes = boxesOf(patcher());
    const named = (name) => boxes.find((candidate) => candidate.varname === `lg_${name}`);
    assert.equal(named('lock').maxclass, 'live.menu');
    assert.deepEqual(named('lock').saved_attribute_attributes.valueof.parameter_enum, ['Ends in *', 'Ends in !', 'Ends in ~', 'Ends in +', 'No lock']);
    assert.equal(named('view').maxclass, 'live.tab');
    assert.deepEqual(named('view').saved_attribute_attributes.valueof.parameter_enum, ['To go', 'Kept']);
    assert.deepEqual(named('view').saved_attribute_attributes.valueof.parameter_initial, [0]);
    // Live makes an undo step of every change to a stored control (seen in
    // Live 12.4 as 'Undo Change in "LettingGo"'). Looking at the other list
    // must not put a step on top of the one that takes "Let go" back.
    assert.equal(named('view').saved_attribute_attributes.valueof.parameter_invisible, 2, 'the tab is not stored');
    assert.equal(named('lock').saved_attribute_attributes.valueof.parameter_invisible, 1, 'the lock marker is saved with the set');
    for (const [name, text] of [['scan', 'Scan'], ['letgo', 'Let go']]) {
      assert.equal(named(name).maxclass, 'live.text');
      assert.equal(named(name).mode, 0, 'a button, not a switch');
      assert.equal(named(name).text, text);
      assert.equal(named(name).saved_attribute_attributes.valueof.parameter_invisible, 2, 'neither saved nor automated');
    }
    assert.equal(named('list').maxclass, 'chooser');
  });

  it('gives every parameter its own name, and Live a list of them', () => {
    const p = patcher();
    const parameters = boxesOf(p).filter((box) => box.parameter_enable === 1);
    assert.equal(parameters.length, patch.SWITCHES.length + patch.CONTROLS.length + patch.BUTTONS.length);
    const longNames = parameters.map((box) => box.saved_attribute_attributes.valueof.parameter_longname);
    const scriptingNames = parameters.map((box) => box.varname);
    assert.equal(new Set(longNames).size, longNames.length);
    assert.equal(new Set(scriptingNames).size, scriptingNames.length);
    assert.deepEqual(Object.keys(p.parameters).sort(), parameters.map((box) => box.id).sort());
    for (const box of parameters) {
      assert.ok(box.annotation && box.annotation_name, `${box.varname}: text for Live's Info View`);
    }
  });

  it('joins only outlets and inlets that exist', () => {
    const p = patcher();
    const byId = new Map(boxesOf(p).map((box) => [box.id, box]));
    assert.equal(byId.size, p.boxes.length, 'box ids are unique');
    for (const { patchline } of p.lines) {
      const [from, outlet] = patchline.source;
      const [to, inlet] = patchline.destination;
      assert.ok(byId.has(from) && byId.has(to), `cord ${from} -> ${to}`);
      assert.ok(outlet < byId.get(from).numoutlets, `${byId.get(from).text || from} has no outlet ${outlet}`);
      assert.ok(inlet < byId.get(to).numinlets, `${byId.get(to).text || to} has no inlet ${inlet}`);
    }
  });

  it('wires every control, both buttons and the list to the script', () => {
    const p = patcher();
    const byId = new Map(boxesOf(p).map((box) => [box.id, box]));
    const named = (name) => boxesOf(p).find((box) => box.varname === `lg_${name}`);
    const next = (box, outlet = 0) => p.lines
      .map((line) => line.patchline)
      .filter((cord) => cord.source[0] === box.id && cord.source[1] === outlet)
      .map((cord) => byId.get(cord.destination[0]));
    for (const { name } of [...patch.SWITCHES, ...patch.CONTROLS]) {
      const [prepend, ...others] = next(named(name));
      assert.equal(others.length, 0, name);
      assert.equal(prepend.text, `prepend setting ${name}`);
      assert.deepEqual(next(prepend).map(firstWord), ['v8']);
    }
    for (const { name, message } of patch.BUTTONS) {
      const [trigger] = next(named(name));
      assert.equal(trigger.text, `t ${message}`);
      assert.deepEqual(next(trigger).map(firstWord), ['v8']);
    }
    const script = boxesOf(p).find((box) => firstWord(box) === 'v8');
    assert.deepEqual(next(script, 0).map((box) => box.text), ['prepend set']);
    assert.deepEqual(next(script, 1).map((box) => box.varname), ['lg_list']);
    const [pick] = next(named('list'), 0);
    assert.equal(pick.text, 'prepend pick');
    assert.deepEqual(next(pick).map(firstWord), ['v8']);
  });

  it('never asks a switch for its value with a bang, which would flip it', () => {
    const p = patcher();
    const switches = new Set(boxesOf(p).filter((box) => box.maxclass === 'live.text').map((box) => box.id));
    for (const { patchline } of p.lines) {
      assert.equal(switches.has(patchline.destination[0]), false, 'nothing is wired into a switch or a button');
    }
  });

  it('passes audio straight through, left and right', () => {
    const p = patcher();
    const find = (word) => boxesOf(p).find((box) => firstWord(box) === word);
    const cords = p.lines.map((line) => line.patchline)
      .filter((cord) => cord.source[0] === find('plugin~').id)
      .map((cord) => [cord.source[1], cord.destination[0], cord.destination[1]])
      .sort();
    assert.deepEqual(cords, [[0, find('plugout~').id, 0], [1, find('plugout~').id, 1]]);
  });

  it('lays everything out inside the device, without overlaps', () => {
    const p = patcher();
    assert.equal(p.openinpresentation, 1, 'the device view is the presentation view');
    assert.equal(p.openrect[3], patch.DEVICE_HEIGHT);
    assert.equal(p.devicewidth, patch.DEVICE_WIDTH);
    const onShow = boxesOf(p).filter((box) => box.presentation === 1);
    assert.equal(onShow.length, patch.SWITCHES.length + patch.CONTROLS.length + patch.BUTTONS.length
      + patch.CONTROLS.filter((control) => control.label).length + 3,
    'switches, controls, buttons, labels, the list, the title and the status line');
    for (const box of onShow) {
      const [x, y, w, h] = box.presentation_rect;
      const what = box.varname || box.text;
      assert.ok(x >= 0 && y >= 0 && x + w <= patch.DEVICE_WIDTH && y + h <= patch.DEVICE_HEIGHT, `${what} is outside the device`);
    }
    for (let i = 0; i < onShow.length; i++) {
      for (let j = i + 1; j < onShow.length; j++) {
        const [ax, ay, aw, ah] = onShow[i].presentation_rect;
        const [bx, by, bw, bh] = onShow[j].presentation_rect;
        const apart = ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay;
        assert.ok(apart, `${onShow[i].varname || onShow[i].text} overlaps ${onShow[j].varname || onShow[j].text}`);
      }
    }
  });
});

describe('the device, run in a mini Max against a fake Live', () => {
  it('loads looking for everything, and waits to be asked', () => {
    const { live, report, status, rows } = device();
    assert.equal(status(), 'Press Scan');
    assert.deepEqual(rows(), []);
    assert.deepEqual(report().settings, ALL_ON);
    assert.equal(report().view, 'go');
    assert.deepEqual(live.deleted, []);
  });

  it('Scan fills the list, and the tab switches between what goes and what was kept', () => {
    const { max, status, rows } = device();
    max.click('lg_scan');
    assert.equal(status(), '6 to go, 1 kept');
    assert.deepEqual(rows(), [
      'Bass > Utility: switched off',
      'Track Spare: no clips, no devices',
      'Track Idea: no clips, no devices',
      'Return Delay: nothing sends to it',
      'Scene 3: empty, below the last clip',
      'Scene 4: empty, below the last clip',
    ]);
    max.choose('lg_view', 1);
    assert.deepEqual(rows(), ['Bass > EQ Eight: its on/off is automated']);
    max.choose('lg_view', 0);
    assert.equal(rows().length, 6);
  });

  it('Let go removes the list and keeps the device whose on/off is automated', () => {
    const { live, max, status, rows } = device();
    max.click('lg_scan');
    max.click('lg_letgo');
    assert.equal(status(), 'Removed 6');
    assert.deepEqual(rows(), []);
    assert.deepEqual(live.names(), ['Bass', 'Drums', 'Kick']);
    assert.deepEqual(live.returnNames(), ['Reverb']);
    assert.deepEqual(live.deviceNames(), ['Bass > EQ Eight', 'Bass > Saturator']);
    assert.equal(live.undo(), 6, 'one undo brings all of it back');
    assert.deepEqual(live.names(), ['Bass', 'Drums', 'Kick', 'Spare', 'Idea']);
  });

  it('Let go before any scan removes nothing', () => {
    const { live, max, status } = device();
    max.click('lg_letgo');
    assert.equal(status(), 'Scan first');
    assert.deepEqual(live.deleted, []);
  });

  it('a click on a line shows that thing in Live', () => {
    const { live, max } = device();
    max.click('lg_scan');
    max.clickRow('lg_list', 0);
    assert.equal(live.view.selectedDevice, live.thing('utility').id);
    max.clickRow('lg_list', 2);
    assert.equal(live.view.selectedTrack, live.thing('idea').id);
    max.choose('lg_view', 1);
    max.clickRow('lg_list', 0);
    assert.equal(live.view.selectedDevice, live.thing('automated').id);
    assert.deepEqual(live.deleted, []);
  });

  it('each switch changes its own setting and nothing else', () => {
    const { max, report } = device();
    for (const { name } of patch.SWITCHES) {
      max.choose(`lg_${name}`, 0);
      assert.deepEqual(report().settings, { ...ALL_ON, [name]: false }, name);
      max.choose(`lg_${name}`, 1);
      assert.deepEqual(report().settings, ALL_ON, name);
    }
  });

  it('each position of the Lock menu sets its marker', () => {
    const { max, report } = device();
    ['*', '!', '~', '+', ''].forEach((marker, position) => {
      max.choose('lg_lock', position);
      assert.equal(report().settings.lockMarker, marker);
    });
  });

  it('a switch turned off takes its kind off the list at once', () => {
    const { max, rows, status } = device();
    max.click('lg_scan');
    max.choose('lg_scenes', 0);
    max.choose('lg_tracks', 0);
    assert.deepEqual(rows(), ['Bass > Utility: switched off', 'Return Delay: nothing sends to it']);
    assert.equal(status(), '2 to go, 1 kept');
  });

  it('picks up the values saved with the set, even when the controls stay silent at load', () => {
    const stored = { lg_devices: 0, lg_scenes: 0, lg_lock: 2, lg_view: 1 };
    for (const controlsSpeak of [true, false]) {
      const { report } = device(messy(), { stored, controlsSpeak });
      assert.deepEqual(report().settings, { devices: false, tracks: true, returns: true, scenes: false, clips: true, lockMarker: '~' });
      assert.equal(report().view, 'stay');
    }
  });

  it('goes quiet when it is deleted', () => {
    const { live, max } = device();
    max.click('lg_scan');
    max.close();
    max.click('lg_letgo');
    assert.deepEqual(live.deleted, []);
  });
});

describe('the trace build', () => {
  it('is written to trace/, which git ignores, and never to device/', () => {
    assert.equal(path.dirname(TRACE_FILE), TRACE_DIR);
    assert.notEqual(TRACE_DIR, DEVICE_DIR);
    const ignored = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8').split('\n');
    assert.ok(ignored.includes('trace/'));
  });

  it('scans as it loads and appends what it saw to the trace file', () => {
    const written = [];
    class File {
      constructor(name) { this.name = name; this.isopen = true; this.eof = 0; this.position = 0; this.text = ''; }
      writestring(text) {
        assert.ok(text.length < 32767, 'Max cuts a longer string off');
        this.text += text;
      }
      close() {
        assert.ok(this.text.endsWith('\n'), 'each event is one line');
        written.push([this.name, JSON.parse(this.text)]);
      }
    }
    const traced = JSON.parse(outputs({ trace: '/somewhere/scan.jsonl' })['LettingGo.maxpat'].toString('utf8')).patcher;
    const { status, live } = device(messy(), { source: traced, globals: { File } });
    assert.equal(status(), '6 to go, 1 kept');
    assert.deepEqual(written.map(([name, event]) => [name, event.event]), [
      ['/somewhere/scan.jsonl', 'init'], ['/somewhere/scan.jsonl', 'scan'],
    ]);
    assert.equal(written[1][1].snapshot.tracks[0].devices[0].automation, 1);
    assert.deepEqual(live.deleted, [], 'loading the trace build changes nothing');
  });
});

describe('LettingGo.amxd', () => {
  const parse = (buffer) => ({
    magic: buffer.subarray(0, 4).toString('latin1'),
    kind: buffer.subarray(8, 12).toString('latin1'),
    meta: buffer.subarray(12, 16).toString('latin1'),
    ptch: buffer.subarray(24, 28).toString('latin1'),
    patchLength: buffer.readUInt32LE(28),
    body: buffer.subarray(32),
  });
  const documentOf = (parsed) => JSON.parse(parsed.body.subarray(0, parsed.body.length - 1).toString('utf8'));

  it('is a Max Audio Effect holding the same patch as the .maxpat', () => {
    const ours = parse(onDisk('LettingGo.amxd'));
    assert.deepEqual([ours.magic, ours.kind, ours.meta, ours.ptch], ['ampf', 'aaaa', 'meta', 'ptch']);
    assert.equal(ours.patchLength, ours.body.length);
    assert.equal(ours.body[ours.body.length - 1], 0, 'ends with a zero byte');
    const inside = documentOf(ours).patcher;
    const beside = patcher();
    assert.deepEqual(inside.boxes, beside.boxes);
    assert.deepEqual(inside.lines, beside.lines);
    assert.deepEqual(inside.parameters, beside.parameters);
    assert.equal(inside.project.amxdtype, Buffer.from('aaaa').readUInt32BE(0));
  });

  it('matches the blank Max Audio Effect that ships with Live', (context) => {
    if (!fs.existsSync(BLANK_DEVICE)) {
      context.skip('Live is not installed here');
      return;
    }
    const blank = parse(fs.readFileSync(BLANK_DEVICE));
    const ours = parse(onDisk('LettingGo.amxd'));
    assert.ok(onDisk('LettingGo.amxd').subarray(0, 28).equals(fs.readFileSync(BLANK_DEVICE).subarray(0, 28)), 'same header');
    assert.equal(blank.patchLength, blank.body.length, 'the blank device is laid out the way this test assumes');
    const theirs = documentOf(blank).patcher;
    const mine = documentOf(ours).patcher;
    const missing = Object.keys(theirs).filter((key) => !(key in mine));
    assert.deepEqual(missing, [], 'every patcher setting Live\'s blank device saves');
    assert.deepEqual(mine.project, theirs.project);
    assert.deepEqual(mine.openrect, theirs.openrect, 'the fixed device height');
  });
});

// Not covered here, because only Live and Max can show it:
//   - that Live accepts the generated .amxd, and how it looks in the device view;
//   - what Live really answers for each property the scan reads (the trace
//     build writes that down);
//   - that Live reports automation on a device's on/off switch through
//     automation_state the way its documentation says;
//   - that Live folds one "Let go" into a single undo step.
