'use strict';

// The Letting Go device, described here and turned into Max's patcher JSON.
// build.js writes it out as device/LettingGo.maxpat (to open in Max) and
// device/LettingGo.amxd (to drop into Live).
//
// The script is embedded in the [v8] object (@embed 1), so the device is a
// single file with nothing else to keep beside it.
//
// To change the device: edit the tables below and run `npm run build`. Edits
// made in Max to the generated files are lost at the next build.

const DEVICE_WIDTH = 560;
const LIST_LEFT = 164;
const LIST_WIDTH = DEVICE_WIDTH - LIST_LEFT - 6;   // wide enough for "Track > ... > Device: why it stays"
const DEVICE_HEIGHT = 169;   // fixed by Live

// What to look for. Each is a button that stays down while it is on, and
// sends 1 or 0. `at` is [x, y, width, height] in the device view.
const SWITCHES = [
  {
    name: 'devices', long: 'Find Devices', text: 'Devices', initial: 1, at: [6, 26, 72, 18],
    info: 'Look for devices that are switched off. One whose on/off switch is automated, or might be, is never removed.',
  },
  {
    name: 'tracks', long: 'Find Tracks', text: 'Tracks', initial: 1, at: [82, 26, 72, 18],
    info: 'Look for tracks with no clips and no devices, and groups left with nothing in them.',
  },
  {
    name: 'returns', long: 'Find Returns', text: 'Returns', initial: 1, at: [6, 48, 72, 18],
    info: 'Look for return tracks that no track sends to.',
  },
  {
    name: 'scenes', long: 'Find Scenes', text: 'Scenes', initial: 1, at: [82, 48, 72, 18],
    info: 'Look for empty, unnamed scenes below the last scene that holds a clip.',
  },
  {
    name: 'clips', long: 'Find Muted Clips', text: 'Muted clips', initial: 1, at: [6, 70, 148, 18],
    info: 'Look for muted (deactivated) clips in the Session and the Arrangement. Clips in take lanes and on frozen tracks are never removed.',
  },
];

// Tabs and menus. `items` are the choices, in the order letting_go.js expects:
// each control sends the position of the chosen item, counting from 0.
const CONTROLS = [
  {
    name: 'lock', kind: 'live.menu', long: 'Lock Marker',
    items: ['Ends in *', 'Ends in !', 'Ends in ~', 'Ends in +', 'No lock'], initial: 0,
    at: [66, 93, 88, 18], label: ['Lock', [6, 93, 58, 18]],
    info: 'A track, return, device or clip whose name ends with this character is never removed. On a track, it also protects the devices and clips on it.',
  },
  {
    // Not stored: which list is showing is not part of the set, and Live
    // makes an undo step of every change to a stored control. A click here
    // must never come between "Let go" and the undo that takes it back.
    name: 'view', kind: 'live.tab', long: 'List', items: ['To go', 'Kept'], initial: 0, stored: false,
    at: [LIST_LEFT, 4, LIST_WIDTH, 18],
    info: 'To go: what Let go will remove. Kept: what would have gone but is protected, and why.',
  },
];

const BUTTONS = [
  {
    name: 'scan', long: 'Scan', text: 'Scan', message: 'scan', at: [6, 118, 148, 20],
    info: 'Look through the set and list what can go. Scanning changes nothing.',
  },
  {
    name: 'letgo', long: 'Let Go', text: 'Let go', message: 'letgo', at: [6, 142, 148, 20],
    info: 'Remove everything in the To go list. The set is checked again first, and anything that changed since the scan is left alone. One undo brings it all back.',
  },
];

const LIST = { name: 'list', at: [LIST_LEFT, 26, LIST_WIDTH, 112] };
const TITLE = { text: 'Letting Go', at: [6, 4, 148, 18] };
const STATUS = { name: 'status', text: 'Starting', at: [LIST_LEFT, 143, LIST_WIDTH, 18] };

function describe(script, { remote = false } = {}) {
  const boxes = [];
  const lines = [];
  let count = 0;

  const add = (box) => {
    const id = `obj-${++count}`;
    boxes.push({ box: { id, ...box } });
    return id;
  };
  const wire = (source, outlet, destination, inlet = 0) => {
    lines.push({ patchline: { source: [source, outlet], destination: [destination, inlet] } });
  };
  const widthOf = (text) => Math.max(40, Math.round(text.length * 5.9) + 16);
  const object = (text, x, y, numinlets, outlettype, extra = {}) => add({
    maxclass: 'newobj', text, numinlets, numoutlets: outlettype.length, outlettype,
    patching_rect: [x, y, widthOf(text), 20], ...extra,
  });
  const note = (text, x, y, width = 240, rows = 1) => add({
    maxclass: 'comment', text, numinlets: 1, numoutlets: 0, patching_rect: [x, y, width, 6 + 14 * rows],
  });
  const shown = (rect) => ({ presentation: 1, presentation_rect: rect });
  const parameter = (control, valueof) => ({
    parameter_enable: 1,
    varname: `lg_${control.name}`,
    annotation: control.info,
    annotation_name: control.long,
    saved_attribute_attributes: {
      valueof: {
        parameter_longname: control.long,
        parameter_shortname: control.long,
        parameter_type: 2,          // a list of choices
        parameter_modmode: 0,
        ...valueof,
      },
    },
  });

  // ---- the script and what feeds it ------------------------------------

  const columnX = (i) => 20 + i * 112;
  const scriptY = 300;

  note('Letting Go. Generated by patch.js: edit that and run `npm run build`; changes made here are lost at the next build.', 20, 12, 620);

  const thisDevice = object('live.thisdevice', 20, 44, 1, ['bang', 'int', 'int']);
  const onLoad = object('t b b', 20, 80, 1, ['bang', 'bang']);
  note('When the device has loaded: first (right) ask the tab and menu for their current values, then (left) start the script.', 70, 80, 600);
  wire(thisDevice, 0, onLoad, 0);

  const v8 = object('v8 LettingGo @embed 1', 20, scriptY, 1, remote ? ['', '', ''] : ['', ''], {
    filename: 'LettingGo.js',
    saved_object_attributes: { parameter_enable: 0 },
    textfile: { text: script, filename: 'LettingGo.js', flags: 1, embed: 1, autowatch: 1 },
  });
  note('The whole script lives inside this object (double-click to read it). It is built from rules.js and letting_go.js.', 200, scriptY, 600);
  wire(onLoad, 0, v8, 0);

  // Trace build only (`node build.js --trace`): a third outlet through which
  // the script asks to be called back outside Live's notification, so that it
  // can run the commands in trace/commands.txt (see build.js).
  if (remote) {
    const later = object('deferlow', 420, scriptY + 40, 1, ['']);
    const run = object('t runremote', 420, scriptY + 70, 1, ['runremote']);
    note('TRACE BUILD: remote control.', 520, scriptY + 40, 200);
    wire(v8, 2, later, 0);
    wire(later, 0, run, 0);
    wire(run, 0, v8, 0);
  }

  let column = 0;

  // The "what to look for" switches. They are not asked for their value
  // at load (a bang would flip them); the script reads them itself.
  for (const control of SWITCHES) {
    const x = columnX(column++);
    const box = add({
      maxclass: 'live.text', mode: 1, text: control.text, texton: control.text,
      numinlets: 1, numoutlets: 2, outlettype: ['', ''],
      patching_rect: [x, 160, Math.min(control.at[2], 104), 18], ...shown(control.at),
      ...parameter(control, {
        parameter_enum: ['off', 'on'], parameter_mmax: 1,
        parameter_initial_enable: 1, parameter_initial: [control.initial],
        parameter_invisible: 1,   // saved with the set, not automated
      }),
    });
    note(control.long, x, 138, 104);
    const prepend = object(`prepend setting ${control.name}`, x, 210, 1, ['']);
    wire(box, 0, prepend, 0);
    wire(prepend, 0, v8, 0);
  }

  for (const control of CONTROLS) {
    const x = columnX(column++);
    const box = add({
      maxclass: control.kind, numinlets: 1, numoutlets: 3, outlettype: ['', '', 'float'],
      patching_rect: [x, 160, 100, control.at[3]], ...shown(control.at),
      ...(control.kind === 'live.tab' ? { multiline: 0, num_lines_patching: 1, num_lines_presentation: 1 } : {}),
      ...parameter(control, {
        parameter_enum: control.items, parameter_mmax: control.items.length - 1,
        parameter_initial_enable: 1, parameter_initial: [control.initial],
        parameter_unitstyle: 9,
        parameter_invisible: control.stored === false ? 2 : 1,   // 1: saved with the set, not automated
      }),
    });
    wire(onLoad, 1, box, 0);     // a bang makes a tab or menu send its current item
    note(control.long, x, 138, 104);
    const prepend = object(`prepend setting ${control.name}`, x, 210, 1, ['']);
    wire(box, 0, prepend, 0);
    wire(prepend, 0, v8, 0);
    if (control.label) {
      add({
        maxclass: 'live.comment', text: control.label[0], numinlets: 1, numoutlets: 0, textjustification: 0,
        patching_rect: [x, 116, 100, 18], ...shown(control.label[1]),
      });
    }
  }

  for (const button of BUTTONS) {
    const x = columnX(column++);
    const box = add({
      maxclass: 'live.text', mode: 0, text: button.text, texton: button.text,
      numinlets: 1, numoutlets: 2, outlettype: ['', ''],
      patching_rect: [x, 160, 100, 20], ...shown(button.at),
      ...parameter(button, {
        parameter_enum: ['off', 'on'], parameter_mmax: 1,
        parameter_invisible: 2,     // a button: neither saved nor automated
      }),
    });
    note(button.long, x, 138, 104);
    const message = object(`t ${button.message}`, x, 210, 1, ['']);
    wire(box, 0, message, 0);
    wire(message, 0, v8, 0);
  }

  const report = add({
    maxclass: 'message', text: 'report', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [columnX(column), 210, 50, 20],
  });
  note('Click to print what the script knows to the Max Console.', columnX(column), 160, 110, 3);
  wire(report, 0, v8, 0);
  column++;

  // ---- what the script sends back --------------------------------------

  const setStatus = object('prepend set', 20, scriptY + 40, 1, ['']);
  const status = add({
    maxclass: 'live.comment', text: STATUS.text, numinlets: 1, numoutlets: 0, textjustification: 0,
    varname: `lg_${STATUS.name}`,
    patching_rect: [20, scriptY + 76, 260, 18], ...shown(STATUS.at),
  });
  wire(v8, 0, setStatus, 0);
  wire(setStatus, 0, status, 0);

  // The list. The script fills it (clear, then append ...); a click on a
  // line sends the line's number back, and the script shows that thing in Live.
  const listX = 320;
  const list = add({
    maxclass: 'chooser', numinlets: 1, numoutlets: 6, outlettype: ['', '', '', '', '', ''],
    parameter_enable: 0, fontname: 'Arial', fontsize: 10.0, fontface: 0, items: [],
    margin: 4, selectedclick: 1, keynavigate: 0, enabledrag: 0,
    varname: `lg_${LIST.name}`,
    bgcolor: [0.16, 0.16, 0.16, 1.0],
    stripecolor: [0.19, 0.19, 0.19, 1.0],
    textcolor: [0.85, 0.85, 0.85, 1.0],
    saved_attribute_attributes: {
      bgcolor: { expression: 'themecolor.live_lcd_bg' },
      stripecolor: { expression: 'themecolor.live_lcd_bg' },
      textcolor: { expression: 'themecolor.live_lcd_control_fg' },
    },
    patching_rect: [listX, scriptY + 76, 260, 112], ...shown(LIST.at),
  });
  note('The list of findings. Click a line to see that track, device or scene in Live.', listX, scriptY + 40, 280, 2);
  wire(v8, 1, list, 0);
  const pick = object('prepend pick', listX, scriptY + 200, 1, ['']);
  wire(list, 0, pick, 0);
  wire(pick, 0, v8, 0);

  add({
    maxclass: 'live.comment', text: TITLE.text, numinlets: 1, numoutlets: 0, textjustification: 0, fontface: 1,
    patching_rect: [20, scriptY + 110, 148, 18], ...shown(TITLE.at),
  });

  // ---- audio passes straight through -----------------------------------

  const audioX = columnX(column);
  const audioIn = object('plugin~', audioX, 44, 2, ['signal', 'signal']);
  const audioOut = object('plugout~', audioX, 80, 2, ['signal', 'signal']);
  note('Audio in to audio out, untouched.', audioX + 70, 62, 110, 2);
  wire(audioIn, 0, audioOut, 0);
  wire(audioIn, 1, audioOut, 1);

  // Max saves a table of the device's parameters beside the boxes:
  // box id -> [long name, short name, 0].
  const parameters = {};
  for (const { box } of boxes) {
    const saved = box.saved_attribute_attributes && box.saved_attribute_attributes.valueof;
    if (box.parameter_enable === 1 && saved) {
      parameters[box.id] = [saved.parameter_longname, saved.parameter_shortname, 0];
    }
  }

  return { boxes, lines, parameters };
}

// The patcher settings Live's own blank "Max Audio Effect" is saved with,
// plus: open in presentation mode, which is the device view.
function patcher(script, options) {
  const { boxes, lines, parameters } = describe(script, options);
  return {
    fileversion: 1,
    appversion: { major: 9, minor: 0, revision: 0, architecture: 'x64', modernui: 1 },
    classnamespace: 'box',
    rect: [60.0, 100.0, 1400.0, 640.0],
    openrect: [0.0, 0.0, 0.0, DEVICE_HEIGHT],
    bglocked: 0,
    openinpresentation: 1,
    default_fontsize: 10.0,
    default_fontface: 0,
    default_fontname: 'Arial Bold',
    gridonopen: 1,
    gridsize: [8.0, 8.0],
    gridsnaponopen: 1,
    objectsnaponopen: 1,
    statusbarvisible: 2,
    toolbarvisible: 1,
    lefttoolbarpinned: 0,
    toptoolbarpinned: 0,
    righttoolbarpinned: 0,
    bottomtoolbarpinned: 0,
    toolbars_unpinned_last_save: 0,
    tallnewobj: 0,
    boxanimatetime: 500,
    enablehscroll: 1,
    enablevscroll: 1,
    devicewidth: DEVICE_WIDTH,
    description: 'Finds and removes the dead weight in a Live set.',
    digest: '',
    tags: '',
    style: '',
    subpatcher_template: '',
    boxes,
    lines,
    parameters,
    dependency_cache: [],
  };
}

/** The text of device/LettingGo.maxpat. */
function maxpat(script, options) {
  return `${JSON.stringify({ patcher: { ...patcher(script, options), autosave: 0 } }, null, '\t')}\n`;
}

/**
 * The bytes of device/LettingGo.amxd: the same patcher inside the container
 * Live uses for an unfrozen Max Audio Effect (checked against the blank device
 * that ships with Live): "ampf", 4, "aaaa", "meta", 4, 0, "ptch", length,
 * then the patcher JSON and a closing zero byte.
 */
function amxd(script, options) {
  const AUDIO_EFFECT = 'aaaa';
  const document = {
    patcher: {
      ...patcher(script, options),
      latency: 0,
      project: {
        version: 1,
        creationdate: 3590052493,
        modificationdate: 3590052493,
        viewrect: [0.0, 0.0, 300.0, 500.0],
        autoorganize: 1,
        hideprojectwindow: 1,
        showdependencies: 1,
        autolocalize: 0,
        contents: { patchers: {} },
        layout: {},
        searchpath: {},
        detailsvisible: 0,
        amxdtype: Buffer.from(AUDIO_EFFECT).readUInt32BE(0),
        readonly: 0,
        devpathtype: 0,
        devpath: '.',
        sortmode: 0,
        viewmode: 0,
      },
      autosave: 0,
    },
  };
  const body = Buffer.concat([Buffer.from(`${JSON.stringify(document, null, '\t')}\n`, 'utf8'), Buffer.from([0])]);
  const u32 = (value) => {
    const out = Buffer.alloc(4);
    out.writeUInt32LE(value, 0);
    return out;
  };
  return Buffer.concat([
    Buffer.from('ampf'), u32(4), Buffer.from(AUDIO_EFFECT),
    Buffer.from('meta'), u32(4), u32(0),
    Buffer.from('ptch'), u32(body.length), body,
  ]);
}

module.exports = {
  maxpat, amxd, patcher, SWITCHES, CONTROLS, BUTTONS, LIST, STATUS, TITLE, DEVICE_WIDTH, DEVICE_HEIGHT,
};
