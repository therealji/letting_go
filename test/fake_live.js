'use strict';

// A stand-in for Live, just big enough to run letting_go.js in Node.
//
// It models tracks (with groups), return tracks, the master, scenes, Session
// and Arrangement clips, devices with their parameters, racks with chains,
// sends, routing, the selection, and an undo history. Like Live, it answers
// through LiveAPI objects with get / getcount / set / call.
//
// It also keeps Live's rules and records every breach in `violations`:
// deleting at a place that does not exist, deleting the last track or scene,
// deleting the only track in a group, deleting a device on a frozen track,
// and reading an object that is gone (which Live answers with 1, and with 0
// for a count, as if nothing were wrong). Deleting a clip that is not muted,
// or one on a frozen track, is Letting Go's own rule and is recorded too.
// Every deletion is written to `deleted`, so a test can check exactly what
// went and that nothing else did.
//
// Options switch between ways real Live may behave, so the layer can be
// tested against each:
//
//   routing            'json' (Live's way), 'object', or 'garbage'
//   undoGroupsByTurn   do changes made in one call undo as one step?
//   lastInGroup        what deleting the only track in a group does:
//                      'refuse' (Live 12.4: nothing happens, and Max logs
//                      "Couldn't delete track"), 'keep' (the group stays,
//                      empty) or 'drop' (the group goes with it)
//   isActive           what a device's `is_active` says: true (Live's way: 1
//                      when the device and every rack around it is on),
//                      false (there is no such property) or 'always' (1 for
//                      every device, switched off or not)
//   paths              where a path such as "live_set tracks 0 devices 1"
//                      leads: true (to that device), false (nowhere) or
//                      'elsewhere' (to some other object)
//
// `aims` counts how often a LiveAPI object was turned to each object, which
// is the slow part of reading Live; `calls.byPath` and `calls.byId` say how.
//
// `silence(test)` makes Live give no answer for the reads `test(object,
// property)` picks out, the way a property that is not there behaves.

const SONG_ID = 1;
const VIEW_ID = 2;

class FakeLive {
  constructor(options = {}) {
    this.options = { routing: 'json', undoGroupsByTurn: true, lastInGroup: 'refuse', isActive: true, paths: true, ...options };
    this.objects = new Map();
    this.nextId = 10;
    this.song = { type: 'song', id: SONG_ID };
    this.view = { type: 'view', id: VIEW_ID, selectedTrack: 0, selectedScene: 0, selectedDevice: 0, detailClip: 0, highlightedSlot: 0 };
    this.signature = [4, 4];  // the song's time signature
    this.objects.set(SONG_ID, this.song);
    this.objects.set(VIEW_ID, this.view);
    this.tracks = [];
    this.returns = [];
    this.master = null;
    this.scenes = [];
    this.own = null;          // the Letting Go device itself
    this.ids = {};            // outline alias -> id
    this.turn = 0;            // one per user action
    this.undoStack = [];
    this.deleted = [];
    this.console = [];
    this.statuses = [];
    this.lists = [];
    this.violations = [];
    this.calls = { created: 0, get: 0, getcount: 0, set: 0, call: 0, byPath: 0, byId: 0 };
    this.aims = new Map();    // id -> how often something aimed at it
    this.silenced = null;
  }

  // ---- building the set --------------------------------------------------

  register(object, alias) {
    object.id = this.nextId++;
    this.objects.set(object.id, object);
    if (alias) this.ids[alias] = object.id;
    return object;
  }

  parameter(name, value, { min = 0, max = 1, automation = 0, enabled = true, state = 0 } = {}) {
    return this.register({ type: 'parameter', name, value, min, max, automation, enabled, state });
  }

  makeDevice(spec) {
    const device = this.register({
      type: 'device',
      name: spec.name,
      className: spec.className || 'Device',
      parameters: [],
      chains: null,
      returnChains: null,
    }, spec.id);
    device.parameters.push(this.parameter('Device On', spec.on === false ? 0 : 1, {
      automation: spec.automation || 0,
      enabled: spec.enabled !== false,
      state: spec.state || 0,
    }));
    device.parameters.push(this.parameter('Amount', 0.5));
    if (spec.firstParameter) Object.assign(device.parameters[0], spec.firstParameter);
    if (spec.chains) {
      device.chains = spec.chains.map((chain) => this.makeChain(chain));
      device.returnChains = (spec.returnChains || []).map((chain) => this.makeChain(chain));
    }
    return device;
  }

  makeChain(spec) {
    const chain = this.register({ type: 'chain', name: spec.name, devices: [] }, spec.id);
    chain.devices = (spec.devices || []).map((device) => this.makeDevice(device));
    return chain;
  }

  makeClip(envelopes, { muted = false, name = '', start = 0, id } = {}) {
    return this.register({ type: 'clip', envelopes: !!envelopes, muted: !!muted, name, start }, id);
  }

  makeTrack(spec, kind, groupId = null) {
    const isGroup = Array.isArray(spec.children);
    const track = this.register({
      type: 'track',
      kind,
      name: spec.name,
      isGroup,
      groupId,
      arm: !!spec.arm,
      monitoring: spec.monitoring === undefined ? 1 : spec.monitoring,
      frozen: !!spec.frozen,
      input: spec.input === undefined ? 'Ext. In' : spec.input,
      output: spec.output === undefined ? (groupId ? this.objects.get(groupId).name : 'Master') : spec.output,
      slots: [],
      arrangement: [],
      takeLanes: [],
      sendLevels: spec.sends || [],
      sendAutomation: spec.sendAutomation || [],
      devices: [],
    }, spec.id);
    track.mixer = this.register({ type: 'mixer', sends: [] });
    track.devices = (spec.devices || []).map((device) => this.makeDevice(device));
    track.spec = spec;
    return track;
  }

  /**
   * Builds the set. `tracks` and `returns` come from the outline helpers in
   * helpers.js; `scenes` is a count or a list of { name, tempo, signature }.
   * The Letting Go device itself goes on the master unless `host` names the
   * alias of a track or return (or of a chain, to put it inside a rack).
   */
  load({ tracks = [], returns = [], master = {}, scenes = 4, host = null } = {}) {
    const sceneSpecs = typeof scenes === 'number' ? Array.from({ length: scenes }, () => ({})) : scenes;
    this.scenes = sceneSpecs.map((spec) => this.register({
      type: 'scene', name: spec.name || '', tempo: !!spec.tempo, signature: !!spec.signature,
    }, spec.id));

    const addTracks = (outline, groupId) => {
      for (const spec of outline) {
        const track = this.makeTrack(spec, 'track', groupId);
        this.tracks.push(track);
        if (track.isGroup) addTracks(spec.children, track.id);
      }
    };
    addTracks(tracks, null);
    this.returns = returns.map((spec) => this.makeTrack(spec, 'return'));
    this.master = this.makeTrack({ name: 'Main', ...master }, 'master');

    for (const track of this.tracks) {
      const { clips = 0, envelopes = false, arrangement = 0, arrangementEnvelopes = false } = track.spec;
      const filled = Array.isArray(clips) ? clips : Array.from({ length: clips }, (_, i) => i);
      const withEnvelopes = envelopes === true ? filled : (Array.isArray(envelopes) ? envelopes : []);
      // muted / arrangementMuted: true for every clip, or the places of the
      // muted ones. clipNames / arrangementNames / clipIds / arrangementIds:
      // by place. arrangementStarts: in beats; four bars apart otherwise.
      const pick = (which, i) => which === true || (Array.isArray(which) && which.includes(i));
      const at = (table, i, fallback) => (table && table[i] !== undefined ? table[i] : fallback);
      track.slots = this.scenes.map((_, i) => this.register({
        type: 'slot',
        clip: !track.isGroup && filled.includes(i)
          ? this.makeClip(withEnvelopes.includes(i), {
            muted: pick(track.spec.muted, i), name: at(track.spec.clipNames, i, ''), id: at(track.spec.clipIds, i),
          })
          : null,
      }));
      for (let i = 0; i < arrangement; i++) {
        track.arrangement.push(this.makeClip(arrangementEnvelopes === true || arrangementEnvelopes === i, {
          muted: pick(track.spec.arrangementMuted, i),
          name: at(track.spec.arrangementNames, i, ''),
          start: at(track.spec.arrangementStarts, i, i * 16),
          id: at(track.spec.arrangementIds, i),
        }));
      }
      // takeLanes: the number of clips in each take lane, e.g. [2, 0].
      track.takeLanes = (track.spec.takeLanes || []).map((count) => this.register({
        type: 'lane',
        arrangement: Array.from({ length: count }, () => this.makeClip(track.spec.takeLaneEnvelopes === true, {
          muted: track.spec.takeLaneMuted === true,
        })),
      }));
    }
    for (const track of [...this.tracks, ...this.returns]) {
      track.mixer.sends = this.returns.map((_, i) => this.parameter(`Send ${i}`, track.sendLevels[i] || 0, {
        automation: track.sendAutomation[i] || 0,
      }));
    }

    this.own = this.makeDevice({ name: 'Letting Go', className: 'MxDeviceAudioEffect' });
    const home = host === null ? this.master : this.objects.get(this.ids[host]);
    home.devices.push(this.own);
    return this;
  }

  // ---- looking at the set ------------------------------------------------

  thing(alias) {
    const object = this.objects.get(this.ids[alias]);
    if (!object) throw new Error(`nothing in the fake set is called "${alias}"`);
    return object;
  }

  names() {
    return this.tracks.map((track) => track.name);
  }

  returnNames() {
    return this.returns.map((track) => track.name);
  }

  /** Every device in the set as "Track > Device", racks walked into, without Letting Go. */
  deviceNames() {
    const out = [];
    const walk = (devices, trail) => {
      for (const device of devices) {
        if (device !== this.own) out.push(`${trail} > ${device.name}`);
        for (const chain of [...(device.chains || []), ...(device.returnChains || [])]) {
          walk(chain.devices, `${trail} > ${device.name} > ${chain.name}`);
        }
      }
    };
    for (const track of [...this.tracks, ...this.returns, this.master]) walk(track.devices, track.name);
    return out;
  }

  sceneCount() {
    return this.scenes.length;
  }

  /** Every clip as "Track > name @ scene 2" or "@ beat 16" or "@ take lane", muted ones marked. */
  clipNames() {
    const out = [];
    const say = (track, clip, place) => out.push(`${track.name} > ${clip.name || 'Clip'} @ ${place}${clip.muted ? ' (muted)' : ''}`);
    for (const track of this.tracks) {
      track.slots.forEach((slot, i) => { if (slot.clip) say(track, slot.clip, `scene ${i + 1}`); });
      for (const clip of track.arrangement) say(track, clip, `beat ${clip.start}`);
      for (const lane of track.takeLanes) for (const clip of lane.arrangement) say(track, clip, 'take lane');
    }
    return out;
  }

  /** Is this device switched on, and every rack around it too? */
  isActive(device) {
    const isOn = (d) => d.parameters[0].name !== 'Device On' || d.parameters[0].value !== 0;
    const find = (devices, around) => {
      for (const d of devices) {
        const here = around && isOn(d);
        if (d === device) return here;
        for (const chain of [...(d.chains || []), ...(d.returnChains || [])]) {
          const inner = find(chain.devices, here);
          if (inner !== undefined) return inner;
        }
      }
      return undefined;
    };
    for (const track of [...this.tracks, ...this.returns, this.master]) {
      const answer = find(track.devices, true);
      if (answer !== undefined) return answer;
    }
    return false;
  }

  sceneIsEmpty(index) {
    return this.tracks.every((track) => !track.slots[index] || track.slots[index].clip === null);
  }

  get status() {
    return this.statuses[this.statuses.length - 1];
  }

  /** The lines the device last put in its list. */
  get list() {
    return this.lists[this.lists.length - 1];
  }

  // ---- what a user does --------------------------------------------------

  /** Anything the user does between two presses of a button. */
  user(change) {
    this.turn++;
    change(this);
    return this;
  }

  /** Cmd+Z. Returns how many changes it took back. */
  undo() {
    const last = this.undoStack[this.undoStack.length - 1];
    if (!last) return 0;
    const steps = [];
    while (this.undoStack.length) {
      const step = this.undoStack[this.undoStack.length - 1];
      if (steps.length && !(this.options.undoGroupsByTurn && step.turn === last.turn)) break;
      steps.push(this.undoStack.pop());
    }
    this.turn++;
    for (const step of steps) step.restore();
    return steps.length;
  }

  silence(test) {
    this.silenced = test;
  }

  // ---- the API as Max sees it -------------------------------------------

  env() {
    return {
      LiveAPI: this.makeLiveAPI(),
      post: (text) => this.console.push(String(text)),
      status: (text) => this.statuses.push(String(text)),
      show: (lines) => this.lists.push(Array.from(lines)),
    };
  }

  alive(target) {
    return !!target && this.objects.get(target.id) === target;
  }

  resolve(path) {
    if (path === 'live_set') return this.song;
    if (path === 'live_set view') return this.view;
    if (path === 'this_device') return this.own;
    if (/^id \d+$/.test(path)) return null;          // Live's goto does not take an id
    const words = path.split(' ');
    if (words[0] !== 'live_set') throw new Error(`fake Live does not know the path "${path}"`);
    this.calls.byPath++;
    let target = this.song;
    if (this.options.paths === false) target = null;
    if (this.options.paths === 'elsewhere') target = this.master;
    for (let i = 1; i < words.length && target && this.options.paths === true; i++) {
      const list = this.children(target, words[i]);
      if (list !== undefined) target = list[Number(words[++i])];
      else if (target.type === 'song' && words[i] === 'master_track') target = this.master;
      else if (target.type === 'track' && words[i] === 'mixer_device') target = target.mixer;
      else if (target.type === 'slot' && words[i] === 'clip') target = target.clip;
      else target = null;
    }
    return target ? this.aimAt(target.id) : null;
  }

  aimAt(id) {
    this.aims.set(id, (this.aims.get(id) || 0) + 1);
    return this.objects.get(id) || null;
  }

  idList(objects) {
    return objects.flatMap((object) => ['id', object.id]);
  }

  routingValue(property, name) {
    const routing = { display_name: name, identifier: name.length };
    if (this.options.routing === 'object') return [{ [property]: routing }];
    if (this.options.routing === 'garbage') return ['not', 'what', 'was', 'expected'];
    return [JSON.stringify({ [property]: routing })];
  }

  /** The list a list property holds, or undefined if it is not a list property of that object. */
  children(target, property) {
    switch (`${target.type}.${property}`) {
      case 'song.tracks': return this.tracks;
      case 'song.return_tracks': return this.returns;
      case 'song.scenes': return this.scenes;
      case 'track.devices':
      case 'chain.devices': return target.devices;
      case 'track.clip_slots': return target.kind === 'track' ? target.slots : undefined;
      case 'track.arrangement_clips': return target.kind === 'track' ? target.arrangement : undefined;
      case 'track.take_lanes': return target.kind === 'track' && this.options.takeLanes !== false ? target.takeLanes : undefined;
      case 'lane.arrangement_clips': return target.arrangement;
      case 'device.parameters': return target.parameters;
      case 'device.chains': return target.chains === null ? undefined : target.chains;
      case 'device.return_chains': return target.returnChains === null ? undefined : target.returnChains;
      case 'mixer.sends': return target.sends;
      default: return undefined;
    }
  }

  describe(target) {
    if (!this.alive(target)) return 'No object';
    if (this.silenced && this.silenced(target, 'info')) return undefined;
    if (target.type !== 'track') return `id ${target.id}\ntype ${target.type}\ndone`;
    const children = ['arrangement_clips Clip', 'clip_slots ClipSlot', 'devices Device'];
    if (this.options.takeLanes !== false) children.push('take_lanes TakeLane');
    const lines = [`id ${target.id}`, 'type Track', ...children.map((child) => `children ${child}`), 'property name str', 'done'];
    return this.options.info === 'list' ? lines.join(' ').split(' ') : lines.join('\n');
  }

  unavailable(target, property) {
    this.console.push(`error: get: no valid property "${property}" for this ${target.type}`);
    return undefined;
  }

  read(target, property) {
    if (!this.alive(target)) {
      this.violations.push(`read "${property}" from an object that is gone`);
      return 1;
    }
    if (this.silenced && this.silenced(target, property)) return undefined;

    const list = this.children(target, property);
    if (list !== undefined) return this.idList(list);

    const regular = target.type === 'track' && target.kind === 'track';
    switch (`${target.type}.${property}`) {
      case 'song.master_track': return ['id', this.master.id];
      case 'song.signature_numerator': return [this.signature[0]];
      case 'song.signature_denominator': return [this.signature[1]];
      case 'clip.name':
      case 'track.name':
      case 'device.name':
      case 'chain.name':
      case 'parameter.name':
      case 'scene.name': return [target.name];
      case 'track.is_foldable': return regular ? [target.isGroup ? 1 : 0] : [0];
      case 'track.group_track': return ['id', regular && target.groupId ? target.groupId : 0];
      case 'track.can_be_armed': return [regular && !target.isGroup ? 1 : 0];
      case 'track.arm': return regular && !target.isGroup ? [target.arm ? 1 : 0] : this.unavailable(target, property);
      case 'track.current_monitoring_state':
        return regular && !target.isGroup ? [target.monitoring] : this.unavailable(target, property);
      case 'track.is_frozen': return [target.frozen ? 1 : 0];
      case 'track.input_routing_type':
        return regular && !target.isGroup ? this.routingValue(property, target.input) : this.unavailable(target, property);
      case 'track.output_routing_type':
        return target.kind === 'master' ? this.unavailable(target, property) : this.routingValue(property, target.output);
      case 'track.mixer_device': return ['id', target.mixer.id];
      case 'slot.has_clip': return [target.clip ? 1 : 0];
      case 'slot.clip': return ['id', target.clip ? target.clip.id : 0];
      case 'clip.has_envelopes': return [target.envelopes ? 1 : 0];
      case 'clip.muted': return [target.muted ? 1 : 0];
      case 'clip.start_time': return [target.start];
      case 'device.class_name': return [target.className];
      case 'device.can_have_chains': return [target.chains === null ? 0 : 1];
      case 'device.is_active':
        if (this.options.isActive === false) return this.unavailable(target, property);
        return [this.options.isActive === 'always' || this.isActive(target) ? 1 : 0];
      case 'parameter.value': return [target.value];
      case 'parameter.min': return [target.min];
      case 'parameter.max': return [target.max];
      case 'parameter.automation_state': return [target.automation];
      case 'parameter.is_enabled': return [target.enabled ? 1 : 0];
      case 'parameter.state': return [target.state];
      case 'scene.is_empty': return [this.sceneIsEmpty(this.scenes.indexOf(target)) ? 1 : 0];
      case 'scene.tempo_enabled': return [target.tempo ? 1 : 0];
      case 'scene.time_signature_enabled': return [target.signature ? 1 : 0];
      case 'view.selected_track': return ['id', target.selectedTrack];
      case 'view.selected_scene': return ['id', target.selectedScene];
      case 'view.detail_clip': return ['id', target.detailClip];
      case 'view.highlighted_clip_slot': return ['id', target.highlightedSlot];
      default: return this.unavailable(target, property);
    }
  }

  count(target, property) {
    if (!this.alive(target)) {
      this.violations.push(`counted "${property}" of an object that is gone`);
      return 0;
    }
    if (this.silenced && this.silenced(target, property)) return undefined;
    const list = this.children(target, property);
    return list === undefined ? this.unavailable(target, property) : list.length;
  }

  // Takes an object and everything inside it out of the world.
  forget(object) {
    this.objects.delete(object.id);
    for (const key of ['devices', 'parameters', 'chains', 'returnChains', 'slots', 'arrangement', 'takeLanes']) {
      for (const inner of object[key] || []) this.forget(inner);
    }
    if (object.clip) this.forget(object.clip);
    if (object.mixer) {
      for (const send of object.mixer.sends) this.forget(send);
      this.objects.delete(object.mixer.id);
    }
  }

  remember(object) {
    this.objects.set(object.id, object);
    for (const key of ['devices', 'parameters', 'chains', 'returnChains', 'slots', 'arrangement', 'takeLanes']) {
      for (const inner of object[key] || []) this.remember(inner);
    }
    if (object.clip) this.remember(object.clip);
    if (object.mixer) {
      this.objects.set(object.mixer.id, object.mixer);
      for (const send of object.mixer.sends) this.remember(send);
    }
  }

  // Letting Go's own rules for clips; Live itself would let these through.
  clipRules(clip, track) {
    if (!clip.muted) this.violations.push(`deleted the clip ${clip.name || clip.id} on ${track.name}, which is not muted`);
    if (track.frozen) this.violations.push(`deleted a clip on ${track.name}, which is frozen`);
  }

  record(what, object, restore) {
    this.deleted.push({ turn: this.turn, what, id: object.id, name: object.name });
    this.undoStack.push({ turn: this.turn, restore });
  }

  callMethod(target, method, args) {
    if (!this.alive(target)) {
      this.violations.push(`called "${method}" on an object that is gone`);
      return;
    }
    const index = Number(args[0]);
    const bad = (list) => !Number.isInteger(index) || index < 0 || index >= list.length;

    if (target.type === 'song' && method === 'delete_track') {
      if (bad(this.tracks)) { this.violations.push(`delete_track ${args[0]}: no such track`); return; }
      const doomed = new Set([this.tracks[index].id]);
      for (const track of this.tracks) if (doomed.has(track.groupId)) doomed.add(track.id);
      if (doomed.size === this.tracks.length) { this.violations.push('Live will not delete its last track'); return; }
      const before = this.tracks.slice();
      const parent = this.tracks[index].groupId;
      const alone = parent && !this.tracks.some((track) => track.groupId === parent && track !== this.tracks[index]);
      if (alone && this.options.lastInGroup === 'refuse') {
        this.violations.push(`Live will not delete ${this.tracks[index].name}, the only track in its group`);
        return;
      }
      const gone = this.tracks.filter((track) => doomed.has(track.id));
      this.tracks = this.tracks.filter((track) => !doomed.has(track.id));
      for (const track of gone) {
        this.forget(track);
        this.record('track', track, () => {});
      }
      let dropped = null;
      if (this.options.lastInGroup === 'drop' && parent && !this.tracks.some((track) => track.groupId === parent)) {
        dropped = this.objects.get(parent);
        this.tracks = this.tracks.filter((track) => track !== dropped);
        this.forget(dropped);
      }
      this.undoStack[this.undoStack.length - 1].restore = () => {
        this.tracks = before;
        for (const track of gone) this.remember(track);
        if (dropped) this.remember(dropped);
      };
      return;
    }
    if (target.type === 'song' && method === 'delete_return_track') {
      if (bad(this.returns)) { this.violations.push(`delete_return_track ${args[0]}: no such return`); return; }
      const before = this.returns.slice();
      const gone = this.returns[index];
      const sends = [];
      this.returns.splice(index, 1);
      for (const track of [...this.tracks, ...this.returns]) {
        const [send] = track.mixer.sends.splice(index, 1);
        sends.push([track, send]);
        this.forget(send);
      }
      this.forget(gone);
      this.record('return', gone, () => {
        this.returns = before;
        this.remember(gone);
        for (const [track, send] of sends) {
          track.mixer.sends.splice(index, 0, send);
          this.remember(send);
        }
      });
      return;
    }
    if (target.type === 'song' && method === 'delete_scene') {
      if (bad(this.scenes)) { this.violations.push(`delete_scene ${args[0]}: no such scene`); return; }
      if (this.scenes.length === 1) { this.violations.push('Live will not delete its last scene'); return; }
      if (!this.sceneIsEmpty(index)) this.violations.push(`deleted scene ${index + 1}, which holds clips`);
      const gone = this.scenes[index];
      const slots = this.tracks.map((track) => track.slots[index]);
      this.scenes.splice(index, 1);
      this.tracks.forEach((track) => this.forget(track.slots.splice(index, 1)[0]));
      this.forget(gone);
      this.record('scene', gone, () => {
        this.scenes.splice(index, 0, gone);
        this.remember(gone);
        this.tracks.forEach((track, i) => {
          track.slots.splice(index, 0, slots[i]);
          this.remember(slots[i]);
        });
      });
      return;
    }
    if ((target.type === 'track' || target.type === 'chain') && method === 'delete_device') {
      if (bad(target.devices)) { this.violations.push(`delete_device ${args[0]}: no such device`); return; }
      if (target.frozen) { this.violations.push('deleted a device on a frozen track'); return; }
      const gone = target.devices[index];
      target.devices.splice(index, 1);
      this.forget(gone);
      this.record('device', gone, () => {
        target.devices.splice(index, 0, gone);
        this.remember(gone);
      });
      return;
    }
    if (target.type === 'slot' && method === 'delete_clip') {
      const gone = target.clip;
      if (!gone) { this.violations.push('delete_clip on a slot that holds no clip'); return; }
      this.clipRules(gone, this.tracks.find((track) => track.slots.includes(target)));
      target.clip = null;
      this.forget(gone);
      this.record('clip', gone, () => {
        target.clip = gone;
        this.remember(gone);
      });
      return;
    }
    if (target.type === 'track' && method === 'delete_clip') {
      // Live takes the clip as "id", n.
      const place = args[0] === 'id' ? target.arrangement.findIndex((clip) => clip.id === Number(args[1])) : -1;
      if (place === -1) { this.violations.push(`delete_clip ${args.join(' ')}: no such clip in the Arrangement of ${target.name}`); return; }
      const gone = target.arrangement[place];
      this.clipRules(gone, target);
      target.arrangement.splice(place, 1);
      this.forget(gone);
      this.record('clip', gone, () => {
        target.arrangement.splice(place, 0, gone);
        this.remember(gone);
      });
      return;
    }
    if (target.type === 'view' && method === 'select_device') {
      target.selectedDevice = Number(args[args.length - 1]);
      return;
    }
    throw new Error(`fake Live cannot call "${method}" on a ${target.type}`);
  }

  write(target, property, values) {
    const id = Number(values[values.length - 1]);
    if (target.type === 'view' && property === 'selected_track') { target.selectedTrack = id; return; }
    if (target.type === 'view' && property === 'selected_scene') { target.selectedScene = id; return; }
    if (target.type === 'view' && property === 'detail_clip') { target.detailClip = id; return; }
    if (target.type === 'view' && property === 'highlighted_clip_slot') { target.highlightedSlot = id; return; }
    throw new Error(`fake Live cannot set "${property}" on a ${target.type}`);
  }

  makeLiveAPI() {
    const live = this;
    return class LiveAPI {
      constructor(callback, path) {
        if (typeof callback !== 'function') path = callback;
        live.calls.created++;
        this._target = null;
        if (path) this.goto(path);
      }

      goto(path) {
        this._target = live.resolve(String(path));
      }

      get id() {
        return live.alive(this._target) ? this._target.id : 0;
      }

      set id(value) {
        live.calls.byId++;
        this._target = live.aimAt(Number(value)) || { id: Number(value), type: 'gone' };
      }

      /** Live's description of the object: its type, children and properties. */
      get info() {
        return live.describe(this._target);
      }

      get(property) {
        live.calls.get++;
        return live.read(this._target, property);
      }

      getcount(property) {
        live.calls.getcount++;
        return live.count(this._target, property);
      }

      set(property, ...values) {
        live.calls.set++;
        live.write(this._target, property, values);
      }

      call(method, ...args) {
        live.calls.call++;
        return live.callMethod(this._target, method, args);
      }
    };
  }
}

module.exports = { FakeLive };
