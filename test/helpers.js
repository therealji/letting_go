'use strict';

// Short ways to describe a set for FakeLive.load, so a test reads like the
// set it is about:
//
//   track('Bass', { clips: 2, devices: [off('EQ Eight'), on('Utility')] })
//   group('Drums', [track('Kick'), track('Snare')])
//   ret('Reverb')
//
// The last argument of each may carry `id`, an alias to find the thing by
// afterwards: live.thing('kick').

/**
 * A track. Options: clips, envelopes, arrangement, arrangementEnvelopes, devices, arm, monitoring, input, output, sends,
 * sendAutomation, frozen, id; and for clips: muted, clipNames, clipIds, arrangementMuted, arrangementNames,
 * arrangementStarts, arrangementIds, takeLanes, takeLaneMuted.
 */
const track = (name, options = {}) => ({ name, ...options });

/** A group track holding `children`. */
const group = (name, children, options = {}) => ({ name, children, ...options });

/** A return track. */
const ret = (name, options = {}) => ({ name, ...options });

/** A device that is switched on. */
const on = (name, options = {}) => ({ name, on: true, ...options });

/** A device that is switched off. Options: automation (1 automated, 2 overridden), enabled, state, id. */
const off = (name, options = {}) => ({ name, on: false, ...options });

/** A rack: a device that holds chains. `state` is on() or off(). */
const rack = (name, chains, options = {}) => ({ name, on: true, chains, ...options });

/** A chain of a rack. */
const chain = (name, devices = [], options = {}) => ({ name, devices, ...options });

module.exports = { track, group, ret, on, off, rack, chain };
