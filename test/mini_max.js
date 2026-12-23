'use strict';

// A very small stand-in for Max: just enough of each object LettingGo.maxpat
// uses to run the patch as written, with its [v8] script talking to FakeLive.
// It lets the tests click the device's controls and follow the messages down
// the patch cords, which is the nearest thing to loading the device that Node
// can do. It follows Max's rules for the order of messages: outlets fire right
// to left, and one outlet feeds its cords right to left.

const vm = require('node:vm');

const atom = (word) => (/^-?\d+(\.\d+)?$/.test(word) ? Number(word) : word);
const atoms = (text) => String(text).split(/\s+/).filter(Boolean).map(atom);
const isParameter = (box) => box.parameter_enable === 1;
const isButton = (box) => box.maxclass === 'live.text' && box.mode === 0;
const isSwitch = (box) => box.maxclass === 'live.text' && box.mode === 1;

class MiniMax {
  /**
   * patcher  the "patcher" object of a .maxpat
   * live     a FakeLive
   * stored   { scriptingName: value } values saved with the Live set, which
   *          take the place of each control's initial value
   * globals  extra things the script can see, such as Max's File object
   */
  constructor(patcher, live, { stored = {}, globals = {} } = {}) {
    this.live = live;
    this.globals = globals;
    this.boxes = new Map();
    this.cords = patcher.lines.map((line) => line.patchline);
    this.notUnderstood = [];   // what Max would complain about in its console
    this.scripts = new Map();

    for (const { box } of patcher.boxes) {
      const copy = { ...box };
      if (isParameter(box)) {
        const saved = box.saved_attribute_attributes.valueof;
        const initial = saved.parameter_initial_enable ? saved.parameter_initial[0] : 0;
        copy.value = box.varname in stored ? stored[box.varname] : initial;
      }
      if (box.maxclass === 'live.comment') copy.shown = box.text;
      if (box.maxclass === 'chooser') copy.rows = [];
      this.boxes.set(box.id, copy);
    }
    for (const box of this.boxes.values()) {
      if (box.maxclass === 'newobj' && atoms(box.text)[0] === 'v8') this.startScript(box);
    }
  }

  named(name) {
    for (const box of this.boxes.values()) if (box.varname === name) return box;
    throw new Error(`no object named "${name}" in the patch`);
  }

  ofClass(first) {
    return [...this.boxes.values()].filter((box) => (
      box.maxclass === first || (box.maxclass === 'newobj' && atoms(box.text)[0] === first)
    ));
  }

  // ---- what happens to the device ---------------------------------------

  /**
   * Live loads the device: the controls take their values, then
   * live.thisdevice bangs. `controlsSpeak` is whether the controls also send
   * their values out as they are restored.
   */
  load({ controlsSpeak = true } = {}) {
    if (controlsSpeak) {
      for (const box of this.boxes.values()) {
        if (isParameter(box) && !isButton(box)) this.out(box, 0, [box.value]);
      }
    }
    for (const box of this.ofClass('live.thisdevice')) this.out(box, 0, ['bang']);
  }

  /** The user picks an item in a tab or menu, or sets a switch. */
  choose(name, value) {
    this.live.turn++;
    this.in(this.named(name), 0, [value]);
  }

  /** The user clicks a button, or a message box in the patch. */
  click(target) {
    const box = typeof target === 'string' ? this.named(target) : target;
    this.live.turn++;
    if (box.maxclass === 'message') this.in(box, 0, ['bang']);
    else this.out(box, 0, [1]);
  }

  /** The user clicks a line of a chooser. */
  clickRow(name, index) {
    const box = this.named(name);
    if (index < 0 || index >= box.rows.length) throw new Error(`the list has no line ${index}`);
    this.live.turn++;
    this.out(box, 1, atoms(box.rows[index]));
    this.out(box, 0, [index]);
  }

  /** The text a live.comment is showing. */
  shown(name) {
    return this.named(name).shown;
  }

  /** The lines a chooser is showing. */
  rows(name) {
    return this.named(name).rows.slice();
  }

  /** The device is deleted. */
  close() {
    for (const script of this.scripts.values()) script.notifydeleted();
  }

  // ---- messages ---------------------------------------------------------

  out(box, outlet, message) {
    const rect = (id) => this.boxes.get(id).patching_rect;
    const cords = this.cords
      .filter((cord) => cord.source[0] === box.id && cord.source[1] === outlet)
      .sort((a, b) => rect(b.destination[0])[0] - rect(a.destination[0])[0]
        || rect(b.destination[0])[1] - rect(a.destination[0])[1]);
    for (const cord of cords) this.in(this.boxes.get(cord.destination[0]), cord.destination[1], message);
  }

  in(box, inlet, message) {
    const [head, ...rest] = message;
    switch (box.maxclass) {
      case 'live.tab':
      case 'live.menu': {
        const last = box.saved_attribute_attributes.valueof.parameter_enum.length - 1;
        if (typeof head === 'number') box.value = Math.max(0, Math.min(last, Math.trunc(head)));
        else if (head !== 'bang') break;
        return this.out(box, 0, [box.value]);
      }
      case 'live.text':
        if (!isSwitch(box)) break;
        if (head === 'bang') box.value = box.value ? 0 : 1;       // a bang flips a switch
        else if (typeof head === 'number') box.value = head ? 1 : 0;
        else break;
        return this.out(box, 0, [box.value]);
      case 'live.comment':
        if (head !== 'set') break;
        box.shown = rest.join(' ');
        return undefined;
      case 'chooser':
        if (head === 'clear') box.rows = [];
        else if (head === 'append') box.rows.push(rest.join(' '));
        else break;
        return undefined;
      case 'message':
        return this.out(box, 0, atoms(box.text));
      case 'comment':
        return undefined;
      case 'newobj':
        return this.object(box, message);
      default:
    }
    this.notUnderstood.push(`${box.maxclass}: doesn't understand "${message.join(' ')}"`);
    return undefined;
  }

  object(box, message) {
    const [name, ...args] = atoms(box.text);
    switch (name) {
      case 't':
      case 'trigger':
        for (let i = args.length - 1; i >= 0; i--) {
          const kind = args[i];
          this.out(box, i, kind === 'b' ? ['bang'] : ['l', 's', 'i', 'f'].includes(kind) ? message : [kind]);
        }
        return;
      case 'prepend':
        this.out(box, 0, [...args, ...(message[0] === 'bang' ? [] : message)]);
        return;
      case 'v8': {
        const script = this.scripts.get(box.id);
        const handler = typeof message[0] === 'number' ? 'msg_int' : message[0];
        if (typeof script[handler] !== 'function') {
          this.notUnderstood.push(`v8: no function ${handler}`);
          return;
        }
        script[handler](...(typeof message[0] === 'number' ? message : message.slice(1)));
        return;
      }
      case 'live.thisdevice':
      case 'plugin~':
      case 'plugout~':
        return;
      default:
        throw new Error(`mini Max has no [${name}] object`);
    }
  }

  startScript(box) {
    if (!(box.textfile && box.textfile.embed === 1 && box.textfile.text)) {
      throw new Error('[v8] has no embedded script');
    }
    const env = this.live.env();
    // Max's outlet(): outlet(n, a, b, ...) or outlet(n, [a, b, ...]).
    const flat = (values) => values.flatMap((value) => (
      value !== null && typeof value === 'object' ? Array.from(value) : [value]
    ));
    const script = {
      LiveAPI: env.LiveAPI,
      post: env.post,
      outlet: (index, ...values) => {
        if (index >= box.numoutlets) throw new Error(`[v8] has no outlet ${index}`);
        this.out(box, index, flat(values));
      },
      patcher: {
        getnamed: (name) => {
          const found = [...this.boxes.values()].find((other) => other.varname === name);
          if (!found) return null;
          return { getvalueof: () => (isParameter(found) ? found.value : null) };
        },
      },
    };
    Object.assign(script, this.globals);
    vm.createContext(script);
    vm.runInContext(box.textfile.text, script, { filename: box.textfile.filename });
    this.scripts.set(box.id, script);
  }
}

module.exports = { MiniMax, atoms };
