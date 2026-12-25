'use strict';

// Tests for letting_go.js, the Live API layer, against a fake Live: what a
// scan reads, what "Let go" removes and what it must never remove.

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { createLettingGo } = require('../letting_go.js');
const rules = require('../rules.js');
const { FakeLive } = require('./fake_live.js');
const { track, group, ret, on, off, rack, chain } = require('./helpers.js');

const lives = [];

afterEach(() => {
  for (const live of lives.splice(0)) {
    if (!live.expectViolations) assert.deepEqual(live.violations, [], 'the device broke one of Live\'s rules');
  }
});

/** The device, started in a fake set. */
function boot(set, { options, settings = {}, env = {} } = {}) {
  const live = new FakeLive(options);
  lives.push(live);
  live.load(set);
  const device = createLettingGo({ ...live.env(), ...env });
  for (const [name, value] of Object.entries(settings)) device.setting(name, value);
  device.init();
  /** The user presses a button: 'scan' or 'letGo'. */
  const press = (button) => {
    live.turn++;
    device[button]();
    return live.status;
  };
  /** The Kept list, without changing what the device shows. */
  const whole = (entry) => `${entry.label}: ${entry.why}`;
  const kept = () => device.found().stay.map(whole);
  const toGo = () => device.found().go.map(whole);
  return { live, device, press, kept, toGo };
}

/** A set with a bit of everything. */
const messy = () => ({
  tracks: [
    track('Bass', {
      clips: 2, sends: [0.4, 0],
      devices: [off('EQ Eight', { automation: 1, id: 'automated' }), off('Utility', { id: 'utility' }), on('Saturator')],
    }),
    group('Drums', [track('Kick', { clips: 1 }), track('Spare')], { id: 'drums' }),
    track('Idea', { id: 'idea' }),
  ],
  returns: [ret('Reverb'), ret('Delay')],
  scenes: 6,
});

describe('before a scan', () => {
  it('asks for one, and shows an empty list', () => {
    const { live } = boot(messy());
    assert.equal(live.status, 'Press Scan');
    assert.deepEqual(live.list, []);
  });

  it('removes nothing, and says to scan first', () => {
    const { live, press } = boot(messy());
    assert.equal(press('letGo'), 'Scan first');
    assert.deepEqual(live.deleted, []);
    assert.equal(live.calls.call, 0);
  });
});

describe('a scan', () => {
  it('lists what can go', () => {
    const { live, press } = boot(messy());
    assert.equal(press('scan'), '8 to go, 1 kept');
    assert.deepEqual(live.list, [
      'Bass > Utility: switched off',
      'Track Spare: no clips, no devices',
      'Track Idea: no clips, no devices',
      'Return Delay: nothing sends to it',
      'Scene 3: empty, below the last clip',
      'Scene 4: empty, below the last clip',
      'Scene 5: empty, below the last clip',
      'Scene 6: empty, below the last clip',
    ]);
  });

  it('shows what was kept, and why, on the other tab', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    device.setting('view', 1);
    assert.deepEqual(live.list, ['Bass > EQ Eight: its on/off is automated']);
    device.setting('view', 0);
    assert.equal(live.list.length, 8);
  });

  it('changes nothing in the set', () => {
    const { live, press } = boot(messy());
    press('scan');
    press('scan');
    assert.deepEqual(live.deleted, []);
    assert.equal(live.calls.call, 0);
    assert.equal(live.calls.set, 0);
    assert.equal(live.undo(), 0);
  });

  it('says so when there is nothing to let go', () => {
    const { live, press } = boot({ tracks: [track('Bass', { clips: 1, sends: [0.5] })], returns: [ret('Reverb')], scenes: 1 });
    assert.equal(press('scan'), 'Nothing to let go');
    assert.deepEqual(live.list, []);
  });

  it('says how many things were only kept by a rule', () => {
    const { press } = boot({ tracks: [track('Bass', { clips: 1, devices: [off('EQ Eight', { automation: 1 })] })], scenes: 1 });
    assert.equal(press('scan'), 'Nothing to let go, 1 kept');
  });
});

describe('a switched-off device whose on/off is automated', () => {
  const cases = {
    'on a track': { tracks: [track('Vox', { clips: 1, devices: [off('Auto Filter', { automation: 1 })] })] },
    'with the automation overridden': { tracks: [track('Vox', { clips: 1, devices: [off('Auto Filter', { automation: 2 })] })] },
    'in a rack': {
      tracks: [track('Vox', { clips: 1, devices: [rack('Rack', [chain('A', [on('Gate'), off('Auto Filter', { automation: 1 })])])] })],
    },
    'in a rack inside a rack': {
      tracks: [track('Vox', {
        clips: 1,
        devices: [rack('Outer', [chain('A', [rack('Inner', [chain('B', [off('Auto Filter', { automation: 1 })])])])])],
      })],
    },
    'in a rack\'s return chain': {
      tracks: [track('Vox', {
        clips: 1,
        devices: [{ ...rack('Rack', [chain('A', [on('Gate')])]), returnChains: [chain('Echo', [off('Auto Filter', { automation: 1 })])] }],
      })],
    },
    'on a group track': { tracks: [group('Drums', [track('Kick', { clips: 1 })], { devices: [off('Auto Filter', { automation: 1 })] })] },
    'on a return track': { tracks: [track('Vox', { clips: 1, sends: [0.5] })], returns: [ret('Reverb', { devices: [off('Auto Filter', { automation: 1 })] })] },
    'on the master': { tracks: [track('Vox', { clips: 1 })], master: { devices: [off('Auto Filter', { automation: 1 })] } },
    'as a rack that is itself automated': {
      tracks: [track('Vox', { clips: 1, devices: [{ ...rack('Auto Filter', [chain('A', [on('Gate')])]), on: false, automation: 1 }] })],
    },
  };

  for (const [where, set] of Object.entries(cases)) {
    it(`is never removed: ${where}`, () => {
      const { live, press, toGo, kept } = boot({ scenes: 1, ...set });
      press('scan');
      assert.equal(toGo().some((line) => line.includes('Auto Filter')), false, 'not in the To go list');
      assert.equal(kept().filter((line) => /Auto Filter: its on\/off is automated$/.test(line)).length, 1, 'in the Kept list, with the reason');
      press('letGo');
      assert.equal(live.deviceNames().filter((name) => name.endsWith('> Auto Filter')).length, 1, 'still in the set');
      assert.deepEqual(live.deleted, []);
    });
  }

  it('stays while the plain switched-off devices around it go', () => {
    const { live, press } = boot({
      tracks: [track('Vox', { clips: 1, devices: [off('Gate'), off('Auto Filter', { automation: 1 }), off('Chorus'), on('Reverb'), off('Limiter')] })],
      scenes: 1,
    });
    press('scan');
    assert.equal(press('letGo'), 'Removed 3');
    assert.deepEqual(live.deviceNames(), ['Vox > Auto Filter', 'Vox > Reverb']);
  });

  it('stays when the automation is drawn after the scan', () => {
    const { live, press, kept } = boot(messy());
    press('scan');
    live.user(() => { live.thing('utility').parameters[0].automation = 1; });
    assert.equal(press('letGo'), 'Removed 7, 1 had changed');
    assert.ok(live.deviceNames().includes('Bass > Utility'));
    assert.deepEqual(kept(), ['Bass > EQ Eight: its on/off is automated', 'Bass > Utility: its on/off is automated']);
  });
});

describe('a switched-off device that something else might switch on', () => {
  const vox = (trackOptions, deviceOptions = {}) => ({
    tracks: [track('Vox', { clips: 2, devices: [off('Chorus', { id: 'chorus', ...deviceOptions })], id: 'vox', ...trackOptions })],
    scenes: 2,
  });
  const stays = (set, why, bootOptions) => {
    const { live, press, kept } = boot(set, bootOptions);
    press('scan');
    assert.deepEqual(kept().filter((line) => line.startsWith('Vox')), [`Vox > Chorus: ${why}`]);
    press('letGo');
    assert.deepEqual(live.deviceNames(), ['Vox > Chorus']);
    return live;
  };

  it('stays when a Session clip on its track has automation', () => {
    stays(vox({ envelopes: [1] }), 'a clip on its track has automation');
  });

  it('stays when an Arrangement clip on its track has automation', () => {
    stays(vox({ clips: 0, arrangement: 3, arrangementEnvelopes: 2 }), 'a clip on its track has automation');
  });

  it('stays when a clip in a take lane of its track has automation', () => {
    stays(vox({ takeLanes: [1, 2], takeLaneEnvelopes: true }), 'a clip on its track has automation');
  });

  it('goes when the track has clips but none has automation', () => {
    const { live, press } = boot(vox({ arrangement: 2 }));
    press('scan');
    assert.equal(press('letGo'), 'Removed 1');
    assert.deepEqual(live.deviceNames(), []);
  });

  it('stays when a clip gets automation after the scan', () => {
    const { live, press } = boot(vox({}));
    assert.equal(press('scan'), '1 to go');
    live.user(() => { live.thing('vox').slots[0].clip.envelopes = true; });
    assert.equal(press('letGo'), 'Removed 0, 1 had changed');
    assert.deepEqual(live.deviceNames(), ['Vox > Chorus']);
  });

  it('stays when a macro or device drives its on/off switch', () => {
    stays(vox({}, { enabled: false }), 'a macro or device drives its on/off');
    stays(vox({}, { state: 2 }), 'a macro or device drives its on/off');
  });

  it('stays on a frozen track', () => {
    stays(vox({ frozen: true }), 'its track is frozen');
  });

  it('stays when it is switched back on after the scan', () => {
    const { live, press } = boot(vox({}));
    press('scan');
    live.user(() => { live.thing('chorus').parameters[0].value = 1; });
    assert.equal(press('letGo'), 'Removed 0, 1 had changed');
    assert.deepEqual(live.deviceNames(), ['Vox > Chorus']);
  });

  it('is not even listed when its first control is not an on/off switch', () => {
    const { press, toGo, kept } = boot(vox({}, { firstParameter: { name: 'Macro 1', value: 0 } }));
    press('scan');
    assert.deepEqual([toGo(), kept()], [[], []]);
  });

  describe('when Live does not answer', () => {
    const stayWhenSilent = (test, why, set = vox({ arrangement: 1 })) => {
      const live = new FakeLive();
      lives.push(live);
      live.load(set);
      live.silence(test);
      const device = createLettingGo(live.env());
      device.init();
      device.scan();
      assert.deepEqual(device.found().stay.map(rules.line), [`Vox > Chorus: ${why}`]);
      assert.deepEqual(device.found().go, []);
      live.turn++;
      device.letGo();
      assert.deepEqual(live.deviceNames(), ['Vox > Chorus']);
    };

    it('about the automation of the on/off switch', () => {
      stayWhenSilent((object, property) => object.name === 'Device On' && property === 'automation_state', 'could not read its automation');
    });

    it('about whether the switch can be moved', () => {
      stayWhenSilent((object, property) => object.name === 'Device On' && property === 'is_enabled', 'could not read its on/off switch');
      stayWhenSilent((object, property) => object.name === 'Device On' && property === 'state', 'could not read its on/off switch');
    });

    it('about whether a clip has automation', () => {
      stayWhenSilent((object, property) => property === 'has_envelopes', 'could not read the clips on its track');
    });

    it('about the clips in the Arrangement, or the clip slots', () => {
      stayWhenSilent((object, property) => property === 'arrangement_clips', 'could not read the clips on its track');
      stayWhenSilent((object, property) => property === 'clip_slots', 'could not read the clips on its track');
      stayWhenSilent((object, property) => property === 'has_clip', 'could not read the clips on its track');
    });

    it('about the take lanes', () => {
      stayWhenSilent((object, property) => property === 'take_lanes', 'could not read the clips on its track');
      stayWhenSilent((object, property) => object.type === 'lane' && property === 'arrangement_clips', 'could not read the clips on its track',
        vox({ takeLanes: [1] }));
    });

    it('about whether the track is frozen', () => {
      stayWhenSilent((object, property) => property === 'is_frozen', 'could not read its track');
    });

    it('about the name of the device', () => {
      const set = vox({});
      const live = new FakeLive();
      lives.push(live);
      live.load(set);
      live.silence((object, property) => object.type === 'device' && object.name === 'Chorus' && property === 'name');
      const device = createLettingGo(live.env());
      device.init();
      device.scan();
      assert.deepEqual(device.found().go, []);
      assert.equal(device.found().stay[0].why, 'could not read its name');
    });

    it('about which devices there are: then none is listed, and none removed', () => {
      const live = new FakeLive();
      lives.push(live);
      live.load(vox({}));
      live.silence((object, property) => object.type === 'track' && property === 'devices');
      const device = createLettingGo(live.env());
      device.init();
      device.scan();
      assert.deepEqual([device.found().go, device.found().stay], [[], []]);
    });
  });
});

describe('let go', () => {
  it('removes what the list showed, and nothing else', () => {
    const { live, press } = boot(messy());
    press('scan');
    assert.equal(press('letGo'), 'Removed 8');
    assert.deepEqual(live.names(), ['Bass', 'Drums', 'Kick']);
    assert.deepEqual(live.returnNames(), ['Reverb']);
    assert.deepEqual(live.deviceNames(), ['Bass > EQ Eight', 'Bass > Saturator']);
    assert.equal(live.sceneCount(), 2);
    assert.deepEqual(live.deleted.map((entry) => `${entry.what} ${entry.name}`).sort(), [
      'device Utility', 'return Delay', 'scene ', 'scene ', 'scene ', 'scene ', 'track Idea', 'track Spare',
    ]);
  });

  it('shows what is left afterwards', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    press('letGo');
    assert.deepEqual(live.list, []);
    device.setting('view', 1);
    assert.deepEqual(live.list, ['Bass > EQ Eight: its on/off is automated']);
  });

  it('is taken back by one undo', () => {
    const { live, press } = boot(messy());
    const before = [live.names(), live.returnNames(), live.deviceNames(), live.sceneCount()];
    press('scan');
    press('letGo');
    assert.equal(live.undo(), 8, 'all eight deletions were one step');
    assert.deepEqual([live.names(), live.returnNames(), live.deviceNames(), live.sceneCount()], before);
    assert.equal(live.undo(), 0);
  });

  it('makes all its deletions in one go, so Live can fold them into one undo step', () => {
    const { live, press } = boot(messy());
    press('scan');
    press('letGo');
    assert.equal(new Set(live.deleted.map((entry) => entry.turn)).size, 1);
  });

  it('says so when there is nothing on the list', () => {
    const { live, press } = boot({ tracks: [track('Bass', { clips: 1 })], scenes: 1 });
    press('scan');
    assert.equal(press('letGo'), 'Nothing to let go');
    assert.equal(live.calls.call, 0);
  });

  it('can be pressed again: the second press finds what the first one emptied', () => {
    const { live, press } = boot({
      tracks: [track('Bass', { clips: 1 }), track('Shell', { devices: [off('Utility')] })],
      scenes: 1,
    });
    press('scan');
    assert.equal(press('letGo'), 'Removed 1');
    assert.deepEqual(live.list, ['Track Shell: no clips, no devices']);
    assert.equal(press('letGo'), 'Removed 1');
    assert.deepEqual(live.names(), ['Bass']);
  });
});

describe('removing by identity', () => {
  it('takes the right devices out of a chain, whatever their places', () => {
    const { live, press } = boot({
      tracks: [track('Vox', { clips: 1, devices: [off('A'), on('B'), off('C'), off('D'), on('E'), off('F')] })],
      scenes: 1,
    });
    press('scan');
    assert.equal(press('letGo'), 'Removed 4');
    assert.deepEqual(live.deviceNames(), ['Vox > B', 'Vox > E']);
  });

  it('reaches into racks, and takes a switched-off rack whole', () => {
    const { live, press } = boot({
      tracks: [track('Vox', {
        clips: 1,
        devices: [
          rack('Keep', [chain('Dry', [on('Gate'), off('Old Chorus')]), chain('Wet', [off('Old Delay'), on('Reverb')])]),
          { ...rack('Unused Rack', [chain('A', [on('Inside'), off('Also Inside')])]), on: false },
        ],
      })],
      scenes: 1,
    });
    press('scan');
    assert.equal(press('letGo'), 'Removed 3');
    assert.deepEqual(live.deviceNames(), ['Vox > Keep', 'Vox > Keep > Dry > Gate', 'Vox > Keep > Wet > Reverb']);
  });

  it('lists a device inside a rack by its track and its own name', () => {
    const { live, press } = boot({
      tracks: [track('Vox', { clips: 1, devices: [rack('Keep', [chain('Dry', [on('Gate'), off('Old Chorus')])])] })],
      scenes: 1,
    });
    press('scan');
    assert.deepEqual(live.list, ['Vox > ... > Old Chorus: switched off']);
  });

  it('removes a group by deleting the group itself, which takes the tracks inside with it', () => {
    // Live 12.4 refuses to delete the only track in a group; the other two
    // are ways a different version might behave.
    for (const lastInGroup of ['refuse', 'keep', 'drop']) {
      const { live, press } = boot({
        tracks: [track('Bass', { clips: 1 }), group('Old', [track('A'), group('Older', [track('B')])]), track('Keys', { clips: 1 })],
        scenes: 1,
      }, { options: { lastInGroup } });
      assert.equal(press('scan'), '4 to go');
      assert.equal(press('letGo'), 'Removed 4');
      assert.deepEqual(live.names(), ['Bass', 'Keys']);
      assert.deepEqual(live.violations, [], 'never asked Live for what it refuses');
      live.undo();
      assert.deepEqual(live.names(), ['Bass', 'Old', 'A', 'Older', 'B', 'Keys'], 'one undo brings the group back');
    }
  });

  it('removes the empty tracks of a group that stays, but for one: Live will not empty a group', () => {
    const { live, press, kept } = boot({
      tracks: [track('Bass', { clips: 1 }), group('Drums', [track('A'), track('B'), track('C')], { devices: [on('Glue')] })],
      scenes: 1,
    });
    assert.equal(press('scan'), '2 to go, 1 kept');
    assert.deepEqual(kept(), ['Track A: Live needs a track in its group']);
    assert.equal(press('letGo'), 'Removed 2');
    assert.deepEqual(live.names(), ['Bass', 'Drums', 'A']);
    assert.deepEqual(live.violations, []);
  });

  it('leaves a group alone when a track inside it is not on the list, however deep', () => {
    const lying = {
      ...rules,
      sort: (snapshot) => {
        const wanted = [['group', 'Stems'], ['group', 'Drums'], ['track', 'Spare']];
        const go = [];
        for (const [kind, name] of wanted) {
          const there = snapshot.tracks.find((entry) => entry.name === name);
          if (there) go.push({ kind, id: String(there.id), label: name, why: 'a bug', hostId: String(there.id), position: go.length });
        }
        return { go, stay: [] };
      },
    };
    const { live, press } = boot({
      tracks: [track('Bass', { clips: 1 }), group('Stems', [group('Drums', [track('Spare'), track('Kick', { clips: 1 })])])],
      scenes: 1,
    }, { env: { rules: lying } });
    press('scan');
    assert.equal(press('letGo'), 'Removed 1, 2 would not go');
    assert.deepEqual(live.names(), ['Bass', 'Stems', 'Drums', 'Kick']);
  });

  it('never deletes a group that still has a track in it, whatever it is told', () => {
    const lying = {
      ...rules,
      sort: (snapshot) => ({
        go: [{ kind: 'group', id: String(snapshot.tracks[0].id), label: 'Group Drums', why: 'a bug', hostId: '0', position: 0 }],
        stay: [],
      }),
    };
    const { live, press } = boot({ tracks: [group('Drums', [track('Kick', { clips: 1 })]), track('Bass', { clips: 1 })], scenes: 1 }, { env: { rules: lying } });
    press('scan');
    assert.equal(press('letGo'), 'Removed 0, 1 would not go');
    assert.deepEqual(live.names(), ['Drums', 'Kick', 'Bass']);
    assert.deepEqual(live.deleted, []);
  });

  it('leaves alone what the user deleted in the meantime', () => {
    const { live, press } = boot(messy());
    press('scan');
    live.user(() => {
      const idea = live.thing('idea');
      live.tracks = live.tracks.filter((entry) => entry !== idea);
      live.forget(idea);
    });
    assert.equal(press('letGo'), 'Removed 7, 1 had changed');
    assert.deepEqual(live.names(), ['Bass', 'Drums', 'Kick']);
  });

  it('does not remove what only became dead weight after the scan', () => {
    const { live, press } = boot(messy());
    press('scan');
    live.user(() => {
      const kick = live.tracks.find((entry) => entry.name === 'Kick');
      kick.slots[0].clip = null;          // Kick is now empty too, but was never on the list
    });
    press('letGo');
    assert.ok(live.names().includes('Kick'));
    assert.deepEqual(live.list, ['Group Drums: everything in it is going', 'Track Kick: no clips, no devices']);
  });

  it('counts what Live refused to delete', () => {
    const { live, press } = boot(messy());
    press('scan');
    const real = live.callMethod.bind(live);
    live.callMethod = (target, method, args) => (method === 'delete_device' ? undefined : real(target, method, args));
    assert.equal(press('letGo'), 'Removed 7, 1 would not go');
    assert.ok(live.deviceNames().includes('Bass > Utility'));
  });
});

describe('tracks', () => {
  it('keeps the last track, and the last scene', () => {
    const { live, press } = boot({ tracks: [track('A'), track('B')], scenes: 3 });
    assert.equal(press('scan'), '3 to go, 2 kept');
    press('letGo');
    assert.deepEqual(live.names(), ['A']);
    assert.equal(live.sceneCount(), 1);
  });

  it('keeps an empty track that is armed, monitoring or routed', () => {
    const { live, press, kept } = boot({
      tracks: [
        track('Bass', { clips: 1, output: 'Bus' }),
        track('Bus'),
        track('Mic', { arm: true }),
        track('Synth In', { monitoring: 0 }),
        track('Source'),
        track('Resample', { clips: 1, input: 'Source' }),
        track('Idea'),
      ],
      scenes: 1,
    });
    assert.equal(press('scan'), '1 to go, 4 kept');
    assert.deepEqual(kept(), [
      'Track Bus: Bass plays into it',
      'Track Mic: armed for recording',
      'Track Synth In: monitoring its input',
      'Track Source: Resample takes its input from it',
    ]);
    press('letGo');
    assert.deepEqual(live.names(), ['Bass', 'Bus', 'Mic', 'Synth In', 'Source', 'Resample']);
  });

  it('never removes a track that holds clips or devices, in Session, Arrangement or a take lane', () => {
    const { live, press } = boot({
      tracks: [
        track('Session', { clips: [2] }), track('Arranged', { arrangement: 1 }), track('Takes', { takeLanes: [0, 1] }),
        track('Chain', { devices: [on('Tuner')] }), track('Empty Lanes', { takeLanes: [0, 0] }), track('Idea'),
      ],
      scenes: 3,
    });
    press('scan');
    press('letGo');
    assert.deepEqual(live.names(), ['Session', 'Arranged', 'Takes', 'Chain']);
  });

  it('works in a Live that has no take lanes, by reading Live\'s own description of a track', () => {
    for (const info of ['text', 'list']) {
      const { live, press } = boot({ tracks: [track('Bass', { clips: 1, devices: [off('Utility')] }), track('Idea')], scenes: 1 },
        { options: { takeLanes: false, info } });
      assert.equal(press('scan'), '2 to go');
      press('letGo');
      assert.deepEqual([live.names(), live.deviceNames()], [['Bass'], []]);
    }
  });

  it('keeps empty tracks when neither the take lanes nor that description can be read', () => {
    const live = new FakeLive({ takeLanes: false });
    lives.push(live);
    live.load({ tracks: [track('Bass', { clips: 1 }), track('Idea')], scenes: 1 });
    live.silence((object, property) => property === 'info');
    const device = createLettingGo(live.env());
    device.init();
    device.scan();
    assert.deepEqual(device.found().go, []);
    assert.deepEqual(device.found().stay.map(rules.line), ['Track Idea: could not read its clips']);
  });
});

describe('return tracks', () => {
  const mix = (o = {}) => ({
    tracks: [track('Bass', { clips: 1, sends: [0, 0, 0.3], ...o.bass }), track('Keys', { clips: 1, sends: [0, 0, 0], ...o.keys })],
    returns: [ret('Reverb', o.reverb), ret('Delay', o.delay), ret('Plate', o.plate)],
    scenes: 1,
  });

  it('removes the returns nothing sends to, and keeps the sends of the others in step', () => {
    const { live, press } = boot(mix());
    assert.equal(press('scan'), '2 to go');
    press('letGo');
    assert.deepEqual(live.returnNames(), ['Plate']);
    assert.deepEqual(live.tracks.map((entry) => entry.mixer.sends.map((send) => send.value)), [[0.3], [0]]);
  });

  it('keeps a return when a send to it is automated', () => {
    const { live, press, kept } = boot(mix({ keys: { sendAutomation: [0, 1, 0] } }));
    press('scan');
    assert.deepEqual(kept(), ['Return Delay: the send from Keys is automated']);
    press('letGo');
    assert.deepEqual(live.returnNames(), ['Delay', 'Plate']);
  });

  it('keeps every unused return when a clip anywhere has automation', () => {
    const { live, press, kept } = boot(mix({ keys: { envelopes: true } }));
    press('scan');
    assert.deepEqual(kept(), ['Return Reverb: a clip on Keys has automation', 'Return Delay: a clip on Keys has automation']);
    press('letGo');
    assert.deepEqual(live.returnNames(), ['Reverb', 'Delay', 'Plate']);
  });

  it('keeps a return that a track plays into, or that another return sends to', () => {
    const { press, kept, toGo } = boot(mix({ bass: { output: 'Delay' }, plate: { sends: [0.2, 0, 0] } }));
    press('scan');
    assert.deepEqual(kept(), ['Return Delay: Bass plays into it']);
    assert.deepEqual(toGo(), []);
  });

  it('keeps the return Letting Go sits on', () => {
    const { live, press, kept } = boot({ ...mix({ delay: { id: 'delay' } }), host: 'delay' });
    press('scan');
    assert.deepEqual(kept(), ['Return Delay: Letting Go is on it']);
    press('letGo');
    assert.deepEqual(live.returnNames(), ['Delay', 'Plate']);
  });
});

describe('scenes', () => {
  it('removes only the empty scenes below the last clip, and no clip is lost', () => {
    const { live, press } = boot({ tracks: [track('Bass', { clips: [0, 3] }), track('Keys', { clips: [1] })], scenes: 7 });
    assert.equal(press('scan'), '3 to go');
    press('letGo');
    assert.equal(live.sceneCount(), 4);
    assert.deepEqual(live.tracks.map((entry) => entry.slots.map((slot) => (slot.clip ? 1 : 0)).join('')), ['1001', '0100']);
  });

  it('keeps named scenes and scenes that set a tempo', () => {
    const { live, press, kept } = boot({
      tracks: [track('Bass', { clips: [0] })],
      scenes: [{}, { name: 'Break' }, {}, { tempo: true }, {}],
    });
    press('scan');
    assert.deepEqual(kept(), ['Scene 2: it has a name', 'Scene 4: it sets a tempo or time signature']);
    press('letGo');
    assert.deepEqual(live.scenes.map((entry) => entry.name || (entry.tempo ? 'tempo' : '-')), ['-', 'Break', 'tempo']);
  });
});

describe('muted clips', () => {
  // Scene 3 is empty but sits above a clip, so it is not dead weight.
  const parked = () => ({
    tracks: [
      track('Bass', {
        id: 'bass', clips: [0, 1, 3], muted: [1, 3], clipNames: { 1: 'Old riff' }, clipIds: { 1: 'riff' },
        arrangement: 3, arrangementMuted: [1], arrangementNames: { 1: 'Take 2' }, arrangementStarts: [0, 64, 96],
        arrangementIds: { 1: 'take' }, devices: [on('Saturator')],
      }),
      track('Vox', { clips: 1, muted: true, takeLanes: [2], takeLaneMuted: true, devices: [on('EQ Eight')] }),
      track('Keys', { clips: 2, devices: [on('Piano')] }),
    ],
    scenes: 4,
  });
  const LISTED = [
    'Bass > Old riff (scene 2): muted',
    'Bass > Clip (scene 4): muted',
    'Bass > Take 2 (bar 17): muted',
    'Vox > Clip (scene 1): muted',
  ];

  it('are listed, from the Session and the Arrangement, but not from take lanes', () => {
    const { live, press, toGo, kept } = boot(parked());
    assert.equal(press('scan'), '4 to go');
    assert.deepEqual(toGo(), LISTED);
    assert.deepEqual(kept(), []);
    assert.deepEqual(live.list, LISTED);
    assert.deepEqual(live.deleted, []);
  });

  it('go with Let go, and nothing else does', () => {
    const { live, press } = boot(parked());
    press('scan');
    assert.equal(press('letGo'), 'Removed 4');
    assert.deepEqual(live.deleted.map((gone) => gone.what), ['clip', 'clip', 'clip', 'clip']);
    assert.deepEqual(live.clipNames(), [
      'Bass > Clip @ scene 1', 'Bass > Clip @ beat 0', 'Bass > Clip @ beat 96',
      'Vox > Clip @ take lane (muted)', 'Vox > Clip @ take lane (muted)',
      'Keys > Clip @ scene 1', 'Keys > Clip @ scene 2',
    ]);
    assert.deepEqual(live.names(), ['Bass', 'Vox', 'Keys']);
  });

  it('come back with one undo', () => {
    const { live, press } = boot(parked());
    const before = live.clipNames();
    press('scan');
    press('letGo');
    assert.equal(live.undo(), 4);
    assert.deepEqual(live.clipNames(), before);
  });

  it('are left alone when they were switched back on after the scan', () => {
    const { live, press } = boot(parked());
    press('scan');
    live.user(() => { live.thing('riff').muted = false; });
    assert.equal(press('letGo'), 'Removed 3, 1 had changed');
    assert.ok(live.clipNames().includes('Bass > Old riff @ scene 2'));
  });

  it('are removed by identity: another clip in the same slot is not the clip that was listed', () => {
    const { live, press } = boot(parked());
    press('scan');
    live.user(() => {
      const slot = live.tracks[0].slots[1];
      live.forget(slot.clip);
      slot.clip = live.makeClip(false, { muted: true, name: 'New idea' });
      const [, old] = live.tracks[0].arrangement;
      live.forget(old);
      live.tracks[0].arrangement[1] = live.makeClip(false, { muted: true, name: 'New take', start: 64 });
    });
    assert.equal(press('letGo'), 'Removed 2, 2 had changed');
    assert.ok(live.clipNames().includes('Bass > New idea @ scene 2 (muted)'));
    assert.ok(live.clipNames().includes('Bass > New take @ beat 64 (muted)'));
  });

  it('stay when locked, on a locked track, or on a frozen track', () => {
    const { live, press, toGo, kept } = boot({
      tracks: [
        track('Bass', { clips: 2, muted: true, clipNames: { 0: 'Riff*' }, devices: [on('Saturator')] }),
        track('Vox*', { arrangement: 1, arrangementMuted: true, devices: [on('EQ Eight')] }),
        track('Keys', { clips: 1, muted: true, frozen: true, devices: [on('Piano')] }),
      ],
      scenes: 2,
    });
    press('scan');
    assert.deepEqual(toGo(), ['Bass > Clip (scene 2): muted']);
    assert.deepEqual(kept(), [
      'Bass > Riff* (scene 1): locked',
      'Vox* > Clip (bar 1): its track is locked',
      'Keys > Clip (scene 1): its track is frozen',
    ]);
    assert.equal(press('letGo'), 'Removed 1');
    assert.equal(live.clipNames().length, 3);
  });

  it('leave their track and scene to the list that Let go shows afterwards', () => {
    const { press, toGo } = boot({
      tracks: [track('Keys', { clips: 1, devices: [on('Piano')] }), track('Idea', { clips: [1], muted: true })],
      scenes: 2,
    });
    press('scan');
    assert.deepEqual(toGo(), ['Idea > Clip (scene 2): muted']);
    assert.equal(press('letGo'), 'Removed 1');
    assert.deepEqual(toGo(), ['Track Idea: no clips, no devices', 'Scene 2: empty, below the last clip']);
    assert.equal(press('letGo'), 'Removed 2');
  });

  it('with automation protect the devices on their track until they are gone', () => {
    const { press, toGo, kept } = boot({
      tracks: [track('Bass', { clips: 2, muted: [1], envelopes: [1], devices: [off('Utility')] })],
      scenes: 2,
    });
    press('scan');
    assert.deepEqual(toGo(), ['Bass > Clip (scene 2): muted']);
    assert.deepEqual(kept(), ['Bass > Utility: a clip on its track has automation']);
    press('letGo');
    assert.deepEqual(toGo(), ['Bass > Utility: switched off', 'Scene 2: empty, below the last clip']);
  });

  it('are not listed when Live will not say whether they are muted', () => {
    const { live, press, toGo } = boot(parked());
    live.silence((object, property) => object.type === 'clip' && property === 'muted');
    assert.equal(press('scan'), 'Nothing to let go');
    assert.deepEqual(toGo(), []);
    assert.equal(press('letGo'), 'Nothing to let go');
  });

  it('are kept when Live will not say their name', () => {
    const { live, press, toGo, kept } = boot(parked());
    live.silence((object, property) => object.type === 'clip' && property === 'name');
    press('scan');
    assert.deepEqual(toGo(), []);
    assert.equal(kept().length, 4);
    assert.ok(kept().every((line) => line.endsWith(': could not read its name')));
  });

  it('say where they start by the time signature, or in beats when Live does not give one', () => {
    const waltz = boot(parked());
    waltz.live.signature = [3, 4];
    waltz.press('scan');
    assert.equal(waltz.toGo()[2], 'Bass > Take 2 (bar 22): muted');
    const mute = boot(parked());
    mute.live.silence((object, property) => property === 'signature_numerator');
    mute.press('scan');
    assert.equal(mute.toGo()[2], 'Bass > Take 2 (beat 65): muted');
  });

  it('come off the lists with the Muted clips switch', () => {
    const { live, device, press } = boot(parked());
    press('scan');
    device.setting('clips', 0);
    assert.equal(live.status, 'Nothing to let go');
    assert.equal(press('letGo'), 'Nothing to let go');
    device.setting('clips', 1);
    assert.equal(live.status, '4 to go');
    assert.deepEqual(live.deleted, []);
  });

  it('are shown in Live when their line is picked', () => {
    const { live, device, press } = boot(parked());
    press('scan');
    device.pick(0);                                   // Bass > Old riff (scene 2)
    assert.equal(live.view.selectedTrack, live.thing('bass').id);
    assert.equal(live.view.highlightedSlot, live.tracks[0].slots[1].id);
    assert.equal(live.view.detailClip, live.thing('riff').id);
    device.pick(2);                                   // Bass > Take 2 (bar 17)
    assert.equal(live.view.detailClip, live.thing('take').id);
    assert.equal(live.view.highlightedSlot, live.tracks[0].slots[1].id, 'an Arrangement clip has no slot to highlight');
    assert.deepEqual(live.deleted, []);
  });

  it('are each aimed at once, like everything else', () => {
    const { live, press } = boot(parked());
    live.aims.clear();
    press('scan');
    assert.deepEqual([...live.aims].filter(([, times]) => times > 1), []);
    assert.equal(live.calls.byId, 0);
  });
});

describe('when Live answers in a way that was not expected', () => {
  it('reads routing sent as an object as well as Live\'s JSON text', () => {
    const { press, kept } = boot({ tracks: [track('Bass', { clips: 1, output: 'Bus' }), track('Bus')], scenes: 1 }, { options: { routing: 'object' } });
    press('scan');
    assert.deepEqual(kept(), ['Track Bus: Bass plays into it']);
  });

  it('keeps every empty track and unused return when routing cannot be made sense of', () => {
    const { live, press, kept } = boot({ tracks: [track('Bass', { clips: 1 }), track('Idea')], returns: [ret('Delay')], scenes: 1 }, { options: { routing: 'garbage' } });
    assert.equal(press('scan'), 'Nothing to let go, 2 kept');
    assert.deepEqual(kept(), ['Track Idea: could not read the routing of Bass', 'Return Delay: could not read the routing of Bass']);
    press('letGo');
    assert.deepEqual([live.names(), live.returnNames()], [['Bass', 'Idea'], ['Delay']]);
  });

  it('keeps groups, and tracks, when a track does not say which group it is in', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load({ tracks: [track('Bass', { clips: 1 }), group('Old', [track('A')])], scenes: 1 });
    live.silence((object, property) => property === 'group_track');
    const device = createLettingGo(live.env());
    device.init();
    device.scan();
    assert.deepEqual(device.found().go, []);
    assert.deepEqual(device.found().stay.map(rules.line), [
      'Group Old: could not read which tracks are in it',
      'Track A: could not read its group',
    ]);
  });

  it('gives up cleanly when Live will not even list the tracks', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load(messy());
    live.silence((object, property) => object.type === 'song' && property === 'tracks');
    const device = createLettingGo(live.env());
    device.init();
    device.scan();
    assert.equal(live.status, 'Error: see Max Console');
    assert.deepEqual(live.list, []);
    assert.match(live.console[live.console.length - 1], /^Letting Go: scan failed/);
    device.letGo();
    assert.equal(live.status, 'Scan first');
    assert.deepEqual(live.deleted, []);
  });

  it('removes nothing when the set cannot be read again at the moment of letting go', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    live.silence((object, property) => object.type === 'song' && property === 'scenes');
    device.letGo();
    assert.equal(live.status, 'Error: see Max Console');
    assert.deepEqual(live.deleted, []);
  });
});

describe('settings', () => {
  it('each switch takes its kind of thing off the lists without reading Live again', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    const reads = live.calls.get + live.calls.getcount;
    device.setting('scenes', 0);
    assert.equal(live.status, '4 to go, 1 kept');
    device.setting('devices', 0);
    assert.equal(live.status, '3 to go');
    device.setting('tracks', 0);
    device.setting('returns', 0);
    assert.equal(live.status, 'Nothing to let go');
    device.setting('devices', 1);
    assert.deepEqual(live.list, ['Bass > Utility: switched off']);
    assert.equal(live.calls.get + live.calls.getcount, reads);
  });

  it('let go removes only the kinds that are switched on', () => {
    const { live, press } = boot(messy(), { settings: { tracks: 0, scenes: 0, returns: 0 } });
    assert.equal(press('scan'), '1 to go, 1 kept');
    press('letGo');
    assert.deepEqual(live.deleted.map((entry) => entry.what), ['device']);
  });

  it('the lock marker protects tracks, returns and devices by name', () => {
    const set = () => ({
      tracks: [track('Bass', { clips: 1, devices: [off('Utility*')] }), track('Idea*')],
      returns: [ret('Delay*')],
      scenes: 1,
    });
    const locked = boot(set());
    assert.equal(locked.press('scan'), 'Nothing to let go, 3 kept');
    assert.deepEqual(locked.kept(), ['Bass > Utility*: locked', 'Track Idea*: locked', 'Return Delay*: locked']);

    const unlocked = boot(set(), { settings: { lock: 4 } });
    assert.equal(unlocked.press('scan'), '3 to go');

    const other = boot(set(), { settings: { lock: 1 } });
    assert.equal(other.press('scan'), '3 to go');

    const custom = boot(set());
    custom.device.setting('marker', 'dea*');
    custom.press('scan');
    assert.deepEqual(custom.kept(), ['Track Idea*: locked']);
  });

  it('an unknown setting is reported and ignored', () => {
    const { live, device } = boot(messy());
    device.setting('volume', 11);
    assert.match(live.console[live.console.length - 1], /unknown setting "volume"/);
  });
});

describe('picking a line of the list', () => {
  it('shows that track, return, device or scene in Live', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    device.pick(0);                                   // Bass > Utility
    assert.equal(live.view.selectedTrack, live.tracks[0].id);
    assert.equal(live.view.selectedDevice, live.thing('utility').id);
    device.pick(2);                                   // Track Idea
    assert.equal(live.view.selectedTrack, live.thing('idea').id);
    device.pick(3);                                   // Return Delay
    assert.equal(live.view.selectedTrack, live.returns[1].id);
    device.pick(4);                                   // Scene 3
    assert.equal(live.view.selectedScene, live.scenes[2].id);
    assert.deepEqual(live.deleted, []);
  });

  it('follows the tab that is showing', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    device.setting('view', 1);
    device.pick(0);
    assert.equal(live.view.selectedDevice, live.thing('automated').id);
  });

  it('ignores a line that is not there', () => {
    const { live, device, press } = boot(messy());
    device.pick(0);
    press('scan');
    device.pick(99);
    device.pick(-1);
    assert.equal(live.view.selectedTrack, 0);
  });
});

describe('Letting Go itself', () => {
  it('makes the track it sits on a track with a device, so that track stays', () => {
    const { press, toGo } = boot({ tracks: [track('Bass', { clips: 1 }), track('Tools', { id: 'tools' })], scenes: 1, host: 'tools' });
    press('scan');
    assert.deepEqual(toGo(), []);
  });

  it('is never removed, even switched off or inside a switched-off rack', () => {
    const set = {
      tracks: [track('Bass', { clips: 1, devices: [{ ...rack('Tools', [chain('A', [], { id: 'inside' })]), on: false }] })],
      scenes: 1,
      host: 'inside',
    };
    const { live, press, kept } = boot(set);
    live.own.parameters[0].value = 0;
    press('scan');
    assert.deepEqual(kept(), ['Bass > Tools: Letting Go is inside it', 'Bass > Tools > A > Letting Go: this is Letting Go']);
    press('letGo');
    assert.deepEqual(live.deleted, []);
  });
});

describe('a large set', () => {
  it('is scanned with a bounded number of questions to Live', () => {
    const tracks = [];
    for (let i = 0; i < 200; i++) {
      tracks.push(track(`Track ${i + 1}`, {
        clips: i % 5 === 0 ? 0 : 6, arrangement: 4, sends: [0.2, 0],
        devices: [on('EQ Eight'), i % 4 === 0 ? off('Utility') : on('Compressor'), on('Limiter')],
      }));
    }
    const { live, press } = boot({ tracks, returns: [ret('Reverb'), ret('Delay')], scenes: 16 });
    const started = Date.now();
    assert.equal(press('scan'), '61 to go');     // 50 devices, 1 return, 10 scenes
    const questions = live.calls.get + live.calls.getcount;
    assert.ok(questions < 40000, `${questions} reads for 200 tracks`);
    const aims = [...live.aims.values()].reduce((sum, times) => sum + times, 0);
    assert.ok(aims <= live.objects.size, `aimed ${aims} times at ${live.objects.size} objects`);
    assert.ok(Date.now() - started < 3000);
    assert.equal(press('letGo'), 'Removed 61');
    assert.equal(live.returnNames().join(), 'Reverb');
    assert.equal(live.deviceNames().filter((name) => name.endsWith('Utility')).length, 0);
    assert.equal(live.undo(), 61);
  });
});

describe('what a scan asks of Live', () => {
  // Turning the reader to another object is the slow part of reading Live
  // (0.3 ms against 0.04 ms for a property, measured in Live 12.4).
  const busy = () => ({
    tracks: [
      track('Bass', {
        id: 'bass', clips: [0, 2], envelopes: [2], arrangement: 2, takeLanes: [2, 0], sends: [0.4, 0],
        devices: [
          off('EQ Eight', { automation: 1 }),
          on('Saturator', { id: 'saturator' }),
          rack('Bass Rack', [
            chain('Clean', [on('Compressor'), off('Utility', { id: 'utility' })]),
            chain('Dirty', [rack('Inner', [chain('A', [on('Erosion', { id: 'erosion' })])], { on: false })]),
          ], { returnChains: [chain('Verb', [on('Reverb')])] }),
        ],
      }),
      group('Drums', [track('Kick', { clips: 1, devices: [on('Drum Rack', { chains: [chain('C1', [on('Simpler')])] })] }), track('Spare')]),
      track('Idea', { arrangement: 1 }),
    ],
    returns: [ret('Reverb', { devices: [on('Reverb')] }), ret('Delay', { devices: [off('Delay')] })],
    master: { devices: [on('Limiter')] },
    scenes: 5,
  });

  it('aims at each object once, by its place in the set', () => {
    const { live, press } = boot(busy());
    live.aims.clear();
    press('scan');
    const again = [...live.aims].filter(([, times]) => times > 1).map(([id]) => live.objects.get(id).type);
    assert.deepEqual(again, []);
    assert.ok(live.aims.size > 60, `${live.aims.size} objects read`);
    assert.equal(live.calls.byPath, live.aims.size);
    assert.equal(live.calls.byId, 0);
  });

  for (const paths of [false, 'elsewhere']) {
    it(`goes by id when a path leads ${paths === false ? 'nowhere' : 'to something else'}`, () => {
      const usual = boot(busy());
      usual.press('scan');
      const { live, press, toGo, kept } = boot(busy(), { options: { paths } });
      press('scan');
      assert.deepEqual(toGo(), usual.toGo());
      assert.deepEqual(kept(), usual.kept());
      assert.ok(live.calls.byId > 60);
      assert.equal(press('letGo'), usual.press('letGo'));
      assert.deepEqual(live.deviceNames(), usual.live.deviceNames());
    });
  }

  it('reads nothing from an object Live cannot find, and keeps it', () => {
    // Asked about nothing, Live answers 1 to every question and 0 to every
    // count: an empty track with no clips, were anyone to believe it.
    const { live, press, toGo, kept } = boot(busy());
    const find = live.aimAt.bind(live);
    live.aimAt = (id) => (id === live.ids.bass ? null : find(id));
    const devices = live.deviceNames();
    press('scan');
    assert.deepEqual(toGo().filter((line) => line.includes('Bass')), []);
    // Spare is empty, but who can say that Bass is not routed to it?
    assert.deepEqual(kept().filter((line) => line.startsWith('Track')), ['Track Spare: could not read the routing of ']);
    press('letGo');
    assert.equal(live.names().includes('Bass'), true);
    assert.deepEqual(live.deviceNames().filter((name) => name.startsWith('Bass')), devices.filter((name) => name.startsWith('Bass')));
    assert.deepEqual(live.violations, []);     // nothing was asked of the missing track
  });

  it('aims afresh once the scan is over', () => {
    const { live, press } = boot(busy());
    press('scan');
    live.aims.clear();
    press('scan');
    assert.ok(live.aims.size > 60);
    assert.equal(Math.max(...live.aims.values()), 1);
  });

  it('takes Live\'s word that a device is on, and looks at the switch of any other', () => {
    const { live, press, toGo, kept } = boot(busy());
    const asked = [];
    live.silence((object, property) => { asked.push(`${object.id} ${property}`); return false; });
    press('scan');
    assert.equal(asked.includes(`${live.ids.saturator} is_active`), true);
    assert.equal(asked.includes(`${live.ids.saturator} parameters`), false);
    assert.equal(asked.includes(`${live.ids.utility} parameters`), true);
    // Erosion is switched on, inside a rack that is off: not active, yet not off.
    assert.equal(asked.includes(`${live.ids.erosion} parameters`), true);
    assert.deepEqual(toGo(), [
      'Delay > Delay: switched off',
      'Track Spare: no clips, no devices',
      'Scene 4: empty, below the last clip',
      'Scene 5: empty, below the last clip',
    ]);
    assert.deepEqual(kept(), [
      'Bass > EQ Eight: its on/off is automated',
      'Bass > Bass Rack > Clean > Utility: a clip on its track has automation',
      'Bass > Bass Rack > Dirty > Inner: a clip on its track has automation',
      'Return Delay: a clip on Bass has automation',
    ]);
  });

  for (const isActive of [true, false, 'always']) {
    it(`reads the same set whatever Live says about active devices (${isActive})`, () => {
      const usual = boot(busy());
      usual.press('scan');
      const { live, press, toGo, kept } = boot(busy(), { options: { isActive } });
      press('scan');
      if (isActive === 'always') {
        // Every device counts as switched on, so none is listed: wrong, but on the safe side.
        const devices = (lines) => lines.filter((line) => line.includes(' > '));
        assert.deepEqual(devices(toGo()), []);
        assert.deepEqual(devices(kept()), []);
        const before = live.deviceNames();
        press('letGo');
        assert.deepEqual(live.deviceNames(), before);
      } else {
        assert.deepEqual(toGo(), usual.toGo());
        assert.deepEqual(kept(), usual.kept());
        assert.deepEqual(live.violations, []);
      }
    });
  }
});

describe('the trace build', () => {
  it('scans as it loads and writes down what Live reported and what was removed', () => {
    const events = [];
    const { live, press } = boot(messy(), { env: { trace: (event) => events.push(JSON.parse(JSON.stringify(event))) } });
    assert.deepEqual(events.map((event) => event.event), ['init', 'scan']);
    assert.equal(live.status, '8 to go, 1 kept');
    const scan = events[1];
    assert.equal(scan.snapshot.tracks.length, 5);
    assert.equal(scan.go.length, 8);
    assert.equal(scan.stay[0].why, 'its on/off is automated');
    assert.match(scan.routings[0].raw, /display_name/);
    const asked = (what, property) => scan.probe.find((entry) => entry.what === what && entry.property === property);
    assert.deepEqual(asked('track 0 device 0 parameter 0', 'automation_state').get, '[1]');
    assert.deepEqual(asked('track 0', 'devices').count, 3);
    assert.match(asked('track 0', 'info').get, /take_lanes/);
    assert.equal(scan.probe.some((entry) => entry.error || entry.getError), false);
    press('letGo');
    const letgo = events[events.length - 1];
    assert.equal(letgo.event, 'letgo');
    assert.equal(letgo.removed, 8);
    assert.equal(letgo.items.every((entry) => entry.gone), true);
  });

  it('is the only build that scans by itself', () => {
    const { live } = boot(messy());
    assert.equal(live.status, 'Press Scan');
    assert.equal(live.calls.get, 0);
  });
});

describe('report', () => {
  it('prints what the script knows', () => {
    const { live, device, press } = boot(messy());
    assert.equal(device.report().scanned, false);
    press('scan');
    press('letGo');
    const info = device.report();
    assert.deepEqual(info.settings, { devices: true, tracks: true, returns: true, scenes: true, clips: true, lockMarker: '*' });
    assert.equal(info.removed, 8);
    assert.deepEqual(info.kept, { device: 1, track: 0, return: 0, scene: 0, clip: 0, total: 1 });
    assert.match(live.console[live.console.length - 1], /^Letting Go: \{/);
  });
});

describe('when the device is deleted', () => {
  it('stops answering', () => {
    const { live, device, press } = boot(messy());
    press('scan');
    device.dispose();
    device.scan();
    device.letGo();
    device.pick(0);
    assert.deepEqual(live.deleted, []);
  });
});
