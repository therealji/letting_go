'use strict';

// Tests for rules.js: what goes, what stays, and why. No Live, no Max.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rules = require('../rules.js');

// ---- building snapshots ----------------------------------------------------

let nextId = 100;
const id = () => String(nextId++);

/** A device, switched off unless told otherwise, with nothing that protects it. */
const dev = (name, o = {}) => ({
  id: id(), name, parentId: 'parent', on: false, automation: 0, enabled: true, state: 0, chains: [], ...o,
});
/** A track that is clearly in use: it has clips. */
const trk = (name, o = {}) => ({
  id: id(), name, isGroup: false, groupId: null, armed: false, monitoring: 1, frozen: false,
  hasClips: true, hasEnvelopes: false, inputFrom: 'Ext. In', outputTo: 'Master', sends: [], devices: [], ...o,
});
/** A track with nothing on it. */
const empty = (name, o = {}) => trk(name, { hasClips: false, ...o });
const grp = (name, o = {}) => trk(name, { isGroup: true, hasClips: false, inputFrom: undefined, ...o });
const ret = (name, o = {}) => trk(name, { hasClips: false, inputFrom: undefined, ...o });
const scene = (o = {}) => ({ id: id(), name: '', empty: true, tempo: false, signature: false, ...o });
const snap = (o = {}) => ({ ownDeviceId: null, tracks: [], returns: [], master: null, scenes: [], ...o });

const QUIET = { value: 0, min: 0, automation: 0 };
const LOUD = { value: 0.6, min: 0, automation: 0 };

// The whole way to each thing and why. `rules.line` is what the device shows,
// which shortens a long way; it has tests of its own.
const whole = (entry) => `${entry.label}: ${entry.why}`;
const lines = (list) => list.map(whole);
const sorted = (snapshot, options) => {
  const { go, stay } = rules.sort(snapshot, options);
  return { go: lines(go), stay: lines(stay) };
};
/** Sorts a set holding one track with one switched-off device. */
const oneDevice = (device, track = {}, options) => sorted(snap({ tracks: [trk('Bass', { devices: [dev('EQ Eight', device)], ...track })] }), options);

// ---- devices ---------------------------------------------------------------

describe('a switched-off device', () => {
  it('goes when nothing protects it', () => {
    assert.deepEqual(oneDevice({}), { go: ['Bass > EQ Eight: switched off'], stay: [] });
  });

  it('is told apart from one that is on, which is not dead weight at all', () => {
    assert.deepEqual(oneDevice({ on: true }), { go: [], stay: [] });
  });

  it('is left out of both lists when Live did not say whether it is on', () => {
    assert.deepEqual(oneDevice({ on: null }), { go: [], stay: [] });
  });

  it('remembers the track or chain that holds it, and the track to show', () => {
    const bass = trk('Bass', { devices: [dev('EQ Eight', { parentId: 'chain-7' })] });
    const [found] = rules.sort(snap({ tracks: [bass] })).go;
    assert.equal(found.kind, 'device');
    assert.equal(found.parentId, 'chain-7');
    assert.equal(found.hostId, bass.id);
    assert.equal(found.id, bass.devices[0].id);
  });
});

describe('a switched-off device whose on/off switch is automated', () => {
  it('stays', () => {
    assert.deepEqual(oneDevice({ automation: 1 }), { go: [], stay: ['Bass > EQ Eight: its on/off is automated'] });
  });

  it('stays when the automation is overridden for the moment', () => {
    assert.deepEqual(oneDevice({ automation: 2 }), { go: [], stay: ['Bass > EQ Eight: its on/off is automated'] });
  });

  it('stays whenever Live did not give a plain "no automation"', () => {
    for (const automation of [null, undefined, NaN, 3, -1, '0', '1', true]) {
      assert.deepEqual(oneDevice({ automation }), { go: [], stay: ['Bass > EQ Eight: could not read its automation'] }, String(automation));
    }
  });

  it('stays wherever it sits: in a rack, on a return, on the master', () => {
    const automated = () => dev('Auto Filter', { automation: 1 });
    const found = sorted(snap({
      tracks: [trk('Bass', { devices: [dev('Rack', { on: true, chains: [{ id: id(), name: 'Dirt', devices: [automated()] }] })] })],
      returns: [ret('Reverb', { devices: [automated()] })],
      master: ret('Main', { devices: [automated()] }),
    }), { returns: false });
    assert.deepEqual(found.go, []);
    assert.deepEqual(found.stay, [
      'Bass > Rack > Dirt > Auto Filter: its on/off is automated',
      'Reverb > Auto Filter: its on/off is automated',
      'Main > Auto Filter: its on/off is automated',
    ]);
  });

  it('stays while the plain switched-off device beside it goes', () => {
    const bass = trk('Bass', { devices: [dev('EQ Eight', { automation: 1 }), dev('Utility'), dev('Gate', { on: true })] });
    assert.deepEqual(sorted(snap({ tracks: [bass] })), {
      go: ['Bass > Utility: switched off'],
      stay: ['Bass > EQ Eight: its on/off is automated'],
    });
  });
});

describe('a switched-off device that might be switched on by something else', () => {
  it('stays when a clip on its track has automation, since Live does not say what the clip moves', () => {
    assert.deepEqual(oneDevice({}, { hasEnvelopes: true }), { go: [], stay: ['Bass > EQ Eight: a clip on its track has automation'] });
  });

  it('stays when the clips on its track could not be read', () => {
    for (const hasEnvelopes of [null, undefined]) {
      assert.deepEqual(oneDevice({}, { hasEnvelopes }), { go: [], stay: ['Bass > EQ Eight: could not read the clips on its track'] });
    }
  });

  it('stays when a macro or device drives its on/off switch', () => {
    const why = ['Bass > EQ Eight: a macro or device drives its on/off'];
    assert.deepEqual(oneDevice({ enabled: false }), { go: [], stay: why });
    assert.deepEqual(oneDevice({ state: 2 }), { go: [], stay: why });
  });

  it('stays when the switch itself could not be read', () => {
    const why = ['Bass > EQ Eight: could not read its on/off switch'];
    assert.deepEqual(oneDevice({ enabled: null }), { go: [], stay: why });
    assert.deepEqual(oneDevice({ state: null }), { go: [], stay: why });
    assert.deepEqual(oneDevice({ state: 7 }), { go: [], stay: why });
  });

  it('goes when the switch merely has no audible effect right now (state 1)', () => {
    assert.deepEqual(oneDevice({ state: 1 }).go, ['Bass > EQ Eight: switched off']);
  });

  it('stays on a frozen track, where Live allows no changes', () => {
    assert.deepEqual(oneDevice({}, { frozen: true }), { go: [], stay: ['Bass > EQ Eight: its track is frozen'] });
    assert.deepEqual(oneDevice({}, { frozen: null }), { go: [], stay: ['Bass > EQ Eight: could not read its track'] });
  });

  it('stays when its name, or what is inside it, could not be read', () => {
    assert.deepEqual(oneDevice({ name: null }).stay, ['Bass > : could not read its name']);
    assert.deepEqual(oneDevice({ chains: null }).stay, ['Bass > EQ Eight: could not read what is inside it']);
  });

  it('goes only when every single check is clear', () => {
    let combinations = 0;
    let went = 0;
    for (const automation of [0, 1, 2, null]) {
      for (const enabled of [true, false, null]) {
        for (const state of [0, 1, 2, null]) {
          for (const hasEnvelopes of [false, true, null]) {
            for (const frozen of [false, true, null]) {
              for (const name of ['EQ Eight', 'EQ Eight*']) {
                const { go, stay } = oneDevice({ name, automation, enabled, state }, { hasEnvelopes, frozen });
                const clear = automation === 0 && enabled === true && (state === 0 || state === 1)
                  && hasEnvelopes === false && frozen === false && name === 'EQ Eight';
                const what = JSON.stringify({ name, automation, enabled, state, hasEnvelopes, frozen });
                assert.equal(go.length, clear ? 1 : 0, what);
                assert.equal(stay.length, clear ? 0 : 1, what);
                combinations++;
                went += go.length;
              }
            }
          }
        }
      }
    }
    assert.equal(combinations, 864);
    assert.equal(went, 2, 'only state 0 and state 1, with everything else clear');
  });
});

describe('locking a device', () => {
  it('keeps a device whose name ends with the marker', () => {
    assert.deepEqual(oneDevice({ name: 'EQ Eight*' }), { go: [], stay: ['Bass > EQ Eight*: locked'] });
    assert.deepEqual(oneDevice({ name: 'EQ Eight *  ' }).stay, ['Bass > EQ Eight *  : locked']);
  });

  it('keeps every device on a locked track', () => {
    assert.deepEqual(oneDevice({}, { name: 'Bass*' }), { go: [], stay: ['Bass* > EQ Eight: its track is locked'] });
  });

  it('uses the marker it is given, and none at all when the marker is empty', () => {
    assert.deepEqual(oneDevice({ name: 'EQ Eight!' }, {}, { lockMarker: '!' }).stay, ['Bass > EQ Eight!: locked']);
    assert.deepEqual(oneDevice({ name: 'EQ Eight!' }).go, ['Bass > EQ Eight!: switched off']);
    assert.deepEqual(oneDevice({ name: 'EQ Eight*' }, {}, { lockMarker: '' }).go, ['Bass > EQ Eight*: switched off']);
    assert.deepEqual(oneDevice({ name: 'EQ Eight -keep' }, {}, { lockMarker: '-keep' }).stay, ['Bass > EQ Eight -keep: locked']);
  });
});

describe('racks', () => {
  const chainOf = (name, devices) => ({ id: id(), name, devices });

  it('lets a switched-off rack go as one thing, without listing what is inside', () => {
    const rack = dev('Vocal Rack', { chains: [chainOf('Dry', [dev('EQ Eight'), dev('Gate', { on: true })])] });
    assert.deepEqual(sorted(snap({ tracks: [trk('Vox', { devices: [rack] })] })), {
      go: ['Vox > Vocal Rack: switched off'], stay: [],
    });
  });

  it('looks inside a rack that is on, and says where the device is', () => {
    const inner = dev('Rack B', { on: true, chains: [chainOf('Wet', [dev('Chorus')])] });
    const rack = dev('Rack A', { on: true, chains: [chainOf('Dry', [dev('Gate', { on: true })]), chainOf('FX', [inner])] });
    assert.deepEqual(sorted(snap({ tracks: [trk('Vox', { devices: [rack] })] })).go, [
      'Vox > Rack A > FX > Rack B > Wet > Chorus: switched off',
    ]);
  });

  it('keeps a switched-off rack whose on/off is automated, and still looks inside it', () => {
    const rack = dev('Rack', {
      automation: 1,
      chains: [chainOf('A', [dev('Chorus'), dev('Phaser', { automation: 1 })])],
    });
    assert.deepEqual(sorted(snap({ tracks: [trk('Vox', { devices: [rack] })] })), {
      go: ['Vox > Rack > A > Chorus: switched off'],
      stay: ['Vox > Rack: its on/off is automated', 'Vox > Rack > A > Phaser: its on/off is automated'],
    });
  });

  it('never lets go of itself, or of a rack that holds it', () => {
    const own = dev('Letting Go', { id: 'me' });
    const rack = dev('Tools', { chains: [chainOf('A', [dev('Deep', { on: true, chains: [chainOf('B', [own])] })])] });
    const found = sorted(snap({ ownDeviceId: 'me', tracks: [trk('Vox', { devices: [rack] })] }));
    assert.deepEqual(found.go, []);
    assert.deepEqual(found.stay, [
      'Vox > Tools: Letting Go is inside it',
      'Vox > Tools > A > Deep > B > Letting Go: this is Letting Go',
    ]);
  });
});

describe('looking for devices', () => {
  it('covers group tracks, returns and the master as well', () => {
    const found = sorted(snap({
      tracks: [grp('Drums', { devices: [dev('Glue')] })],
      returns: [ret('Reverb', { devices: [dev('EQ')] })],
      master: ret('Main', { devices: [dev('Limiter')] }),
    }), { returns: false, tracks: false });
    assert.deepEqual(found.go, ['Drums > Glue: switched off', 'Reverb > EQ: switched off', 'Main > Limiter: switched off']);
  });

  it('can be switched off', () => {
    assert.deepEqual(oneDevice({}, {}, { devices: false }), { go: [], stay: [] });
    assert.deepEqual(oneDevice({ automation: 1 }, {}, { devices: false }), { go: [], stay: [] });
  });
});

// ---- tracks ----------------------------------------------------------------

describe('an empty track', () => {
  const others = () => [trk('Bass')];
  const one = (o, options) => sorted(snap({ tracks: [...others(), empty('Idea', o)] }), options);

  it('goes when it has no clips and no devices', () => {
    assert.deepEqual(one({}), { go: ['Track Idea: no clips, no devices'], stay: [] });
  });

  it('is not dead weight when it has a clip or a device', () => {
    assert.deepEqual(one({ hasClips: true }), { go: [], stay: [] });
    assert.deepEqual(one({ devices: [dev('Tuner', { on: true })] }), { go: [], stay: [] });
    assert.deepEqual(one({ devices: null }), { go: [], stay: [] });
  });

  it('stays when its clips could not be read', () => {
    assert.deepEqual(one({ hasClips: null }), { go: [], stay: ['Track Idea: could not read its clips'] });
  });

  it('stays when it is armed, or passing its input through', () => {
    assert.deepEqual(one({ armed: true }).stay, ['Track Idea: armed for recording']);
    assert.deepEqual(one({ armed: null }).stay, ['Track Idea: could not read its arm button']);
    assert.deepEqual(one({ monitoring: 0 }).stay, ['Track Idea: monitoring its input']);
    assert.deepEqual(one({ monitoring: null }).stay, ['Track Idea: could not read its monitoring']);
    assert.deepEqual(one({ monitoring: 2 }).go, ['Track Idea: no clips, no devices']);
  });

  it('stays when another track or a return is routed to or from it', () => {
    const into = snap({ tracks: [trk('Bass', { outputTo: 'Bus' }), empty('Bus')] });
    assert.deepEqual(sorted(into).stay, ['Track Bus: Bass plays into it']);
    const from = snap({ tracks: [empty('Source'), trk('Resample', { inputFrom: 'Source' })] });
    assert.deepEqual(sorted(from).stay, ['Track Source: Resample takes its input from it']);
    const viaReturn = snap({ tracks: [trk('Bass'), empty('Print')], returns: [ret('Reverb', { outputTo: 'Print', sends: [] })] });
    assert.deepEqual(sorted(viaReturn, { returns: false }).stay, ['Track Print: Reverb plays into it']);
  });

  it('stays when any other track\'s routing could not be read', () => {
    const set = snap({ tracks: [trk('Bass', { outputTo: null }), empty('Idea')] });
    assert.deepEqual(sorted(set).stay, ['Track Idea: could not read the routing of Bass']);
    const input = snap({ tracks: [trk('Bass', { inputFrom: null }), empty('Idea')] });
    assert.deepEqual(sorted(input).stay, ['Track Idea: could not read the routing of Bass']);
  });

  it('is not held back by tracks that have no such routing at all, like groups', () => {
    const set = snap({ tracks: [grp('Drums'), trk('Kick', { groupId: null }), empty('Idea')] });
    set.tracks[1].groupId = set.tracks[0].id;
    assert.deepEqual(sorted(set).go, ['Track Idea: no clips, no devices']);
  });

  it('stays when locked, or inside a locked group, however deep', () => {
    assert.deepEqual(one({ name: 'Idea*' }).stay, ['Track Idea*: locked']);
    const outer = grp('Stems*');
    const inner = grp('Drums', { groupId: outer.id });
    const spare = empty('Spare', { groupId: inner.id });
    const kick = trk('Kick', { groupId: inner.id });
    assert.deepEqual(sorted(snap({ tracks: [outer, inner, spare, kick] })).stay, ['Track Spare: its group is locked']);
  });

  it('stays when Live did not say which group it is in', () => {
    assert.deepEqual(one({ groupId: undefined }).stay, ['Track Idea: could not read its group']);
  });

  it('can be switched off', () => {
    assert.deepEqual(one({}, { tracks: false }), { go: [], stay: [] });
  });
});

describe('groups', () => {
  const family = (childOptions = [{}, {}], groupOptions = {}) => {
    const group = grp('Drums', groupOptions);
    const children = childOptions.map((o, i) => empty(`Spare ${i + 1}`, { groupId: group.id, outputTo: 'Drums', ...o }));
    return [trk('Bass'), group, ...children];
  };

  it('go when everything inside them goes', () => {
    assert.deepEqual(sorted(snap({ tracks: family() })), {
      go: ['Group Drums: everything in it is going', 'Track Spare 1: no clips, no devices', 'Track Spare 2: no clips, no devices'],
      stay: [],
    });
  });

  it('are left alone as soon as one track inside is in use or protected', () => {
    assert.deepEqual(sorted(snap({ tracks: family([{}, { hasClips: true }]) })), {
      go: ['Track Spare 1: no clips, no devices'], stay: [],
    });
    assert.deepEqual(sorted(snap({ tracks: family([{}, { armed: true }]) })), {
      go: ['Track Spare 1: no clips, no devices'], stay: ['Track Spare 2: armed for recording'],
    });
  });

  it('are left alone when they hold a device themselves, and keep one track: Live will not empty a group', () => {
    const found = sorted(snap({ tracks: family([{}, {}], { devices: [dev('Glue', { on: true })] }) }));
    assert.deepEqual(found, {
      go: ['Track Spare 2: no clips, no devices'],
      stay: ['Track Spare 1: Live needs a track in its group'],
    });
    assert.deepEqual(sorted(snap({ tracks: family([{}], { devices: [dev('Glue', { on: true })] }) })), {
      go: [], stay: ['Track Spare 1: Live needs a track in its group'],
    });
  });

  it('keep one track when they stay for a reason of their own', () => {
    assert.deepEqual(sorted(snap({ tracks: family([{}, {}], { name: null }) })), {
      go: ['Track Spare 2: no clips, no devices'],
      stay: ['Group : could not read its name', 'Track Spare 1: Live needs a track in its group'],
    });
  });

  it('keep one track at each level when a group that stays holds only groups that would go', () => {
    const outer = grp('Stems', { devices: [dev('Glue', { on: true })] });
    const inner = grp('Drums', { groupId: outer.id });
    const tracks = [trk('Bass'), outer, inner, empty('Spare 1', { groupId: inner.id }), empty('Spare 2', { groupId: inner.id })];
    assert.deepEqual(sorted(snap({ tracks })), {
      go: ['Track Spare 2: no clips, no devices'],
      stay: ['Group Drums: Live needs a track in its group', 'Track Spare 1: Live needs a track in its group'],
    });
  });

  it('do not keep a spare track when another track inside is staying anyway', () => {
    const tracks = family([{}, { hasClips: true }], { devices: [dev('Glue', { on: true })] });
    assert.deepEqual(sorted(snap({ tracks })), { go: ['Track Spare 1: no clips, no devices'], stay: [] });
  });

  it('go from the inside out when groups are nested', () => {
    const outer = grp('Stems');
    const inner = grp('Drums', { groupId: outer.id });
    const spare = empty('Spare', { groupId: inner.id });
    assert.deepEqual(sorted(snap({ tracks: [trk('Bass'), outer, inner, spare] })).go, [
      'Group Stems: everything in it is going',
      'Group Drums: everything in it is going',
      'Track Spare: no clips, no devices',
    ]);
  });

  it('go when nothing is inside them at all', () => {
    assert.deepEqual(sorted(snap({ tracks: [trk('Bass'), grp('Old')] })).go, ['Group Old: nothing in it']);
  });

  it('stay when locked, and their lock keeps the tracks inside as well', () => {
    assert.deepEqual(sorted(snap({ tracks: family([{}], { name: 'Drums*' }) })), {
      go: [], stay: ['Track Spare 1: its group is locked'],
    });
    assert.deepEqual(sorted(snap({ tracks: [trk('Bass'), grp('Old*')] })), { go: [], stay: ['Group Old*: locked'] });
  });

  it('never go while any track\'s group is unknown, because deleting a group deletes what is in it', () => {
    const tracks = [trk('Bass', { groupId: undefined }), grp('Old')];
    assert.deepEqual(sorted(snap({ tracks })), { go: [], stay: ['Group Old: could not read which tracks are in it'] });
  });
});

describe('the last track', () => {
  it('stays when every track would go, since Live needs one', () => {
    assert.deepEqual(sorted(snap({ tracks: [empty('A'), empty('B'), empty('C')] })), {
      go: ['Track B: no clips, no devices', 'Track C: no clips, no devices'],
      stay: ['Track A: Live needs at least one track'],
    });
  });

  it('is a whole group when the set starts with one', () => {
    const group = grp('Drums');
    const tracks = [group, empty('Kick', { groupId: group.id }), empty('Snare', { groupId: group.id }), empty('Loose')];
    assert.deepEqual(sorted(snap({ tracks })), {
      go: ['Track Loose: no clips, no devices'],
      stay: [
        'Group Drums: Live needs at least one track',
        'Track Kick: Live needs at least one track',
        'Track Snare: Live needs at least one track',
      ],
    });
  });
});

// ---- returns ---------------------------------------------------------------

describe('a return track', () => {
  /** Two tracks and two returns; `levels` are the sends of Bass and Keys to each return. */
  const mix = ({ bass = [QUIET, QUIET], keys = [QUIET, QUIET], reverb = {}, delay = {}, tracks = {} } = {}) => snap({
    tracks: [trk('Bass', { sends: bass, ...tracks }), trk('Keys', { sends: keys })],
    returns: [
      ret('Reverb', { sends: [QUIET, QUIET], ...reverb }),
      ret('Delay', { sends: [QUIET, QUIET], ...delay }),
    ],
  });

  it('goes when every send to it is all the way down', () => {
    assert.deepEqual(sorted(mix()), { go: ['Return Reverb: nothing sends to it', 'Return Delay: nothing sends to it'], stay: [] });
  });

  it('is in use, and in neither list, as soon as one track sends to it', () => {
    assert.deepEqual(sorted(mix({ keys: [LOUD, QUIET] })), { go: ['Return Delay: nothing sends to it'], stay: [] });
  });

  it('is in use when another return sends to it', () => {
    assert.deepEqual(sorted(mix({ reverb: { sends: [QUIET, LOUD] } })).go, ['Return Reverb: nothing sends to it']);
  });

  it('goes by each send\'s own lowest value', () => {
    const floor = { value: -70, min: -70, automation: 0 };
    assert.equal(sorted(mix({ bass: [floor, floor], keys: [floor, { value: -12, min: -70, automation: 0 }] })).go.length, 1);
  });

  it('stays when a send to it is automated, even though the send is down right now', () => {
    for (const automation of [1, 2]) {
      const found = sorted(mix({ bass: [QUIET, { value: 0, min: 0, automation }] }));
      assert.deepEqual(found, { go: ['Return Reverb: nothing sends to it'], stay: ['Return Delay: the send from Bass is automated'] });
    }
  });

  it('stays when a send could not be read', () => {
    const why = ['Return Reverb: could not read the send from Bass'];
    assert.deepEqual(sorted(mix({ bass: null }), { devices: false }).stay.slice(0, 1), why);
    assert.deepEqual(sorted(mix({ bass: [{ value: null, min: 0, automation: 0 }, QUIET] })).stay, why);
    assert.deepEqual(sorted(mix({ bass: [{ value: 0, min: 0, automation: null }, QUIET] })).stay, why);
  });

  it('stays when any clip has automation, since that might move a send', () => {
    const found = sorted(mix({ tracks: { hasEnvelopes: true } }));
    assert.deepEqual(found, {
      go: [],
      stay: ['Return Reverb: a clip on Bass has automation', 'Return Delay: a clip on Bass has automation'],
    });
    assert.deepEqual(sorted(mix({ tracks: { hasEnvelopes: null } })).stay[0], 'Return Reverb: could not read the clips on Bass');
  });

  it('stays when a track plays straight into it', () => {
    const found = sorted(mix({ tracks: { outputTo: 'Delay' } }));
    assert.deepEqual(found, { go: ['Return Reverb: nothing sends to it'], stay: ['Return Delay: Bass plays into it'] });
  });

  it('stays when locked, or when Letting Go sits on it', () => {
    assert.deepEqual(sorted(mix({ delay: { name: 'Delay*' } })).stay, ['Return Delay*: locked']);
    const set = mix({ delay: { devices: [dev('Letting Go', { id: 'me', on: true })] } });
    set.ownDeviceId = 'me';
    assert.deepEqual(sorted(set).stay, ['Return Delay: Letting Go is on it']);
  });

  it('takes its devices with it when it goes, and has them looked at when it stays', () => {
    const withDevice = (o) => mix({ keys: [QUIET, QUIET], delay: { devices: [dev('Old EQ')], ...o } });
    assert.deepEqual(sorted(withDevice({})).go, ['Return Reverb: nothing sends to it', 'Return Delay: nothing sends to it']);
    assert.deepEqual(sorted(withDevice({ name: 'Delay*' })), {
      go: ['Return Reverb: nothing sends to it'],
      stay: ['Delay* > Old EQ: its track is locked', 'Return Delay*: locked'],
    });
  });

  it('can be switched off', () => {
    assert.deepEqual(sorted(mix(), { returns: false }), { go: [], stay: [] });
  });
});

// ---- scenes ----------------------------------------------------------------

describe('scenes', () => {
  const set = (scenes) => snap({ tracks: [trk('Bass')], scenes });

  it('go when they are empty, unnamed and below the last scene with a clip', () => {
    const found = sorted(set([scene({ empty: false }), scene({ empty: false }), scene(), scene()]));
    assert.deepEqual(found, { go: ['Scene 3: empty, below the last clip', 'Scene 4: empty, below the last clip'], stay: [] });
  });

  it('are not touched when they sit between scenes that hold clips', () => {
    const found = sorted(set([scene({ empty: false }), scene(), scene(), scene({ empty: false }), scene()]));
    assert.deepEqual(found, { go: ['Scene 5: empty, below the last clip'], stay: [] });
  });

  it('stay when they have a name, a tempo or a time signature', () => {
    const found = sorted(set([scene({ empty: false }), scene({ name: 'Outro' }), scene({ tempo: true }), scene({ signature: true }), scene({ name: '   ' })]));
    assert.deepEqual(found, {
      go: ['Scene 5: empty, below the last clip'],
      stay: ['Scene 2: it has a name', 'Scene 3: it sets a tempo or time signature', 'Scene 4: it sets a tempo or time signature'],
    });
  });

  it('stay when something about them could not be read', () => {
    const found = sorted(set([scene({ empty: false }), scene({ name: null }), scene({ tempo: null }), scene({ signature: undefined })]));
    assert.deepEqual(found, {
      go: [],
      stay: ['Scene 2: could not read its name', 'Scene 3: could not read its tempo', 'Scene 4: could not read its tempo'],
    });
  });

  it('count as holding clips when Live did not say whether they are empty', () => {
    const found = sorted(set([scene(), scene({ empty: null }), scene()]));
    assert.deepEqual(found, { go: ['Scene 3: empty, below the last clip'], stay: [] });
  });

  it('keep the first one when all of them are empty, since Live needs one', () => {
    assert.deepEqual(sorted(set([scene(), scene(), scene()])), {
      go: ['Scene 2: empty, below the last clip', 'Scene 3: empty, below the last clip'],
      stay: ['Scene 1: Live needs at least one scene'],
    });
    assert.deepEqual(sorted(set([scene()])), { go: [], stay: ['Scene 1: Live needs at least one scene'] });
  });

  it('can be switched off', () => {
    assert.deepEqual(sorted(set([scene(), scene()]), { scenes: false }), { go: [], stay: [] });
  });
});

// ---- clips -------------------------------------------------------------------

describe('a muted clip', () => {
  /** A muted clip in the Arrangement, starting at `start` beats. */
  const parked = (start, o = {}) => ({ id: id(), name: '', where: 'arrangement', slotId: null, scene: null, start, ...o });
  /** A muted clip in the Session, in the slot of scene `scene`. */
  const inSlot = (scene, o = {}) => ({ id: id(), name: '', where: 'session', slotId: id(), scene, start: null, ...o });
  const bass = (clips, o = {}) => trk('Bass', { mutedClips: clips, ...o });
  const set = (clips, track, o = {}) => snap({ beatsPerBar: 4, tracks: [bass(clips, track)], ...o });

  it('goes, from the Session and from the Arrangement, and says where it is', () => {
    const clips = [inSlot(3, { name: 'Old riff' }), parked(64, { name: 'Take 2' }), parked(0)];
    assert.deepEqual(sorted(set(clips)), {
      go: ['Bass > Old riff (scene 3): muted', 'Bass > Take 2 (bar 17): muted', 'Bass > Clip (bar 1): muted'],
      stay: [],
    });
  });

  it('remembers its track, where it is, and the slot that holds it', () => {
    const clips = [inSlot(2), parked(8)];
    const track = bass(clips);
    const [first, second] = rules.sort(snap({ tracks: [track] })).go;
    assert.deepEqual([first.kind, first.id, first.hostId, first.where, first.slotId],
      ['clip', clips[0].id, track.id, 'session', clips[0].slotId]);
    assert.deepEqual([second.kind, second.id, second.hostId, second.where, second.slotId],
      ['clip', clips[1].id, track.id, 'arrangement', undefined]);
  });

  it('counts bars with the time signature of the song', () => {
    const place = (start, beatsPerBar) => sorted(set([parked(start)], {}, { beatsPerBar })).go[0];
    assert.equal(place(0, 4), 'Bass > Clip (bar 1): muted');
    assert.equal(place(3.99, 4), 'Bass > Clip (bar 1): muted');
    assert.equal(place(4, 4), 'Bass > Clip (bar 2): muted');
    assert.equal(place(6, 3), 'Bass > Clip (bar 3): muted');          // 3/4, or 6/8
    assert.equal(place(7, 3.5), 'Bass > Clip (bar 3): muted');        // 7/8
    assert.equal(place(64, null), 'Bass > Clip (beat 65): muted');    // Live did not say
    assert.equal(place(64, 0), 'Bass > Clip (beat 65): muted');
    assert.equal(place(null, 4), 'Bass > Clip (Arrangement): muted');
  });

  it('stays when its name ends with the lock marker', () => {
    assert.deepEqual(sorted(set([parked(0, { name: 'Take 2*' }), parked(16, { name: 'Take 3 * ' })])), {
      go: [],
      stay: ['Bass > Take 2* (bar 1): locked', 'Bass > Take 3 * (bar 5): locked'],
    });
    assert.deepEqual(sorted(set([parked(0, { name: 'Take 2!' })]), { lockMarker: '!' }).stay, ['Bass > Take 2! (bar 1): locked']);
    assert.deepEqual(sorted(set([parked(0, { name: 'Take 2*' })]), { lockMarker: '' }).go, ['Bass > Take 2* (bar 1): muted']);
  });

  it('stays when its track is locked', () => {
    assert.deepEqual(sorted(snap({ tracks: [trk('Bass*', { mutedClips: [inSlot(1)] })] })), {
      go: [], stay: ['Bass* > Clip (scene 1): its track is locked'],
    });
  });

  it('stays when its track is frozen, or would not say', () => {
    assert.deepEqual(sorted(set([parked(0)], { frozen: true })).stay, ['Bass > Clip (bar 1): its track is frozen']);
    assert.deepEqual(sorted(set([parked(0)], { frozen: null })).stay, ['Bass > Clip (bar 1): could not read its track']);
  });

  it('stays when a name could not be read', () => {
    assert.deepEqual(sorted(set([parked(0, { name: null })])).stay, ['Bass > Clip (bar 1): could not read its name']);
    assert.deepEqual(sorted(snap({ tracks: [trk(null, { mutedClips: [parked(0)] })] })).stay, [' > Clip (beat 1): could not read its name']);
  });

  it('is not listed at all when there is no saying where it is', () => {
    const lost = [parked(0, { where: undefined }), parked(0, { where: 'take lane' }), inSlot(1, { slotId: null })];
    assert.deepEqual(sorted(set(lost)), { go: [], stay: [] });
  });

  it('does not make its track dead weight in the same pass', () => {
    // No devices, and its only clip is muted: still a track with a clip.
    assert.deepEqual(sorted(set([inSlot(1)])), { go: ['Bass > Clip (scene 1): muted'], stay: [] });
  });

  it('is left alone when clips are not looked for', () => {
    assert.deepEqual(sorted(set([inSlot(1), parked(0)]), { clips: false }), { go: [], stay: [] });
  });

  it('comes after everything else in the lists, track by track', () => {
    const tracks = [
      trk('Bass', { devices: [dev('Utility')], mutedClips: [parked(16), inSlot(1, { name: 'Keep*' })] }),
      empty('Idea'),
      trk('Vox', { mutedClips: [inSlot(2)] }),
    ];
    const found = rules.sort(snap({ beatsPerBar: 4, tracks, scenes: [scene({ empty: false }), scene()] }));
    assert.deepEqual(lines(found.go), [
      'Bass > Utility: switched off',
      'Track Idea: no clips, no devices',
      'Scene 2: empty, below the last clip',
      'Bass > Clip (bar 5): muted',
      'Vox > Clip (scene 2): muted',
    ]);
    assert.deepEqual(lines(found.stay), ['Bass > Keep* (scene 1): locked']);
    assert.deepEqual(rules.count(found.go), { device: 1, track: 1, return: 0, scene: 1, clip: 2, total: 5 });
    assert.equal(rules.line(found.go[3]), 'Bass > Clip (bar 5): muted');
  });
});

// ---- the whole ---------------------------------------------------------------

describe('sort', () => {
  const messy = () => snap({
    tracks: [
      trk('Bass', { sends: [LOUD, QUIET], devices: [dev('EQ Eight', { automation: 1 }), dev('Utility')] }),
      empty('Idea', { sends: [QUIET, QUIET] }),
    ],
    returns: [ret('Reverb', { sends: [QUIET, QUIET] }), ret('Delay', { sends: [QUIET, QUIET], devices: [dev('Old EQ')] })],
    master: ret('Main', { devices: [dev('Limiter')] }),
    scenes: [scene({ empty: false }), scene()],
  });

  it('lists devices first, then tracks, returns and scenes, each in the order of the set', () => {
    assert.deepEqual(sorted(messy()), {
      go: [
        'Bass > Utility: switched off',
        'Main > Limiter: switched off',
        'Track Idea: no clips, no devices',
        'Return Delay: nothing sends to it',
        'Scene 2: empty, below the last clip',
      ],
      stay: ['Bass > EQ Eight: its on/off is automated'],
    });
  });

  it('counts what it found by kind, groups among the tracks', () => {
    const { go, stay } = rules.sort(messy());
    assert.deepEqual(rules.count(go), { device: 2, track: 1, return: 1, scene: 1, clip: 0, total: 5 });
    assert.deepEqual(rules.count(stay), { device: 1, track: 0, return: 0, scene: 0, clip: 0, total: 1 });
    assert.equal(rules.count([{ kind: 'group' }, { kind: 'track' }]).track, 2);
  });

  it('does not change the snapshot it is given, and says the same thing twice', () => {
    const set = messy();
    const before = JSON.stringify(set);
    const first = rules.sort(set);
    assert.equal(JSON.stringify(set), before);
    assert.deepEqual(rules.sort(set), first);
  });

  it('looks for everything unless told otherwise', () => {
    const set = messy();
    assert.deepEqual(rules.sort(set), rules.sort(set, { devices: true, tracks: true, returns: true, scenes: true, clips: true, lockMarker: '*' }));
    assert.deepEqual(sorted(messy(), { devices: false, tracks: false, returns: false, scenes: false }), { go: [], stay: [] });
  });

  it('finds nothing in a set it was not given', () => {
    assert.deepEqual(rules.sort(undefined), { go: [], stay: [] });
    assert.deepEqual(rules.sort({}), { go: [], stay: [] });
    assert.deepEqual(rules.sort(snap()), { go: [], stay: [] });
  });
});

describe('a line of the list', () => {
  it('names the thing and gives the reason', () => {
    assert.equal(rules.line({ label: 'Bass > EQ Eight', why: 'switched off' }), 'Bass > EQ Eight: switched off');
    assert.equal(rules.line({ label: 'Track Idea', why: 'no clips, no devices' }), 'Track Idea: no clips, no devices');
  });

  it('shows a device inside racks by its track and its own name, so that the reason still fits', () => {
    assert.equal(
      rules.line({ label: 'Vox > Rack A > FX > Rack B > Wet > Chorus', why: 'its on/off is automated' }),
      'Vox > ... > Chorus: its on/off is automated',
    );
    assert.equal(rules.line({ label: 'Vox > Rack > Chorus', why: 'switched off' }), 'Vox > ... > Chorus: switched off');
  });

  it('leaves the whole way in the label', () => {
    const inner = dev('Chorus');
    const found = rules.sort(snap({
      tracks: [trk('Vox', { devices: [dev('Rack', { on: true, chains: [{ name: 'Wet', devices: [inner] }] })] })],
    }), {});
    assert.equal(found.go[0].label, 'Vox > Rack > Wet > Chorus');
    assert.equal(rules.line(found.go[0]), 'Vox > ... > Chorus: switched off');
  });
});

describe('isLocked', () => {
  it('goes by the end of the name, ignoring spaces after it', () => {
    assert.equal(rules.isLocked('Kick*', '*'), true);
    assert.equal(rules.isLocked('Kick* ', '*'), true);
    assert.equal(rules.isLocked('*Kick', '*'), false);
    assert.equal(rules.isLocked('Kick', '*'), false);
    assert.equal(rules.isLocked('Kick*', ''), false);
    assert.equal(rules.isLocked(null, '*'), false);
    assert.equal(rules.isLocked('*', '*'), true);
  });
});

describe('the sources', () => {
  for (const file of ['rules.js', 'letting_go.js']) {
    it(`${file} sticks to ES5 syntax and methods`, () => {
      const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
      const banned = {
        'arrow function': /=>/,
        'template literal': /`/,
        'let/const/class': /\b(let|const|class|async|await|yield|import)\b/,
        'spread or rest': /\.\.\./,
        'ES2015+ method': /\.(includes|startsWith|endsWith|padStart|padEnd|repeat|find|findIndex|fill|flat|flatMap|assign|entries|values|from|of)\(/,
        'double-quoted string': /"/,
      };
      for (const [what, pattern] of Object.entries(banned)) {
        assert.equal(pattern.test(code), false, `${file} uses ${what}`);
      }
    });
  }
});
