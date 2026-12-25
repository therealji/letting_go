// Letting Go: the script for the [v8] object in LettingGo.amxd.
// Built by build.js from rules.js and letting_go.js. Do not edit this
// file: change those and run `npm run build`.

// ===== rules.js =====
/*
 * Letting Go: the rules.
 *
 * Pure decisions, no Live API and no Max globals. Given a picture of the set
 * (the "snapshot" that letting_go.js reads from Live), `sort` says what can
 * go and what has to stay, each with a reason:
 *
 *   sort(snapshot, options) -> { go: [item], stay: [item] }
 *
 *   item = { kind, id, label, why, parentId, hostId, where, slotId, position }
 *     kind      'device' | 'track' | 'group' | 'return' | 'scene' | 'clip'
 *     label     where it is, for the list in the device: "Bass > EQ Eight"
 *     why       the reason, in a few words
 *     parentId  devices only: the track or chain that holds the device
 *     hostId    the track to show when the item is picked in the list
 *     where     clips only: 'session' or 'arrangement'
 *     slotId    Session clips only: the clip slot that holds the clip
 *
 * `go` is everything the device would remove. `stay` is only what would have
 * gone but for a rule that protects it, so the user can see what was spared
 * and why. Things nobody would call dead weight are in neither list.
 *
 * The rule above all others: nothing goes unless every check says it is safe.
 * A value of null in the snapshot means "Live did not say", and anything the
 * rules cannot be sure about stays.
 *
 * What counts as dead weight:
 *
 *   devices   switched off. Kept when the on/off switch is automated, when a
 *             macro or another device drives the switch, when any clip on the
 *             track has automation (Live does not tell a device which control
 *             a clip's automation moves, so it might be this switch), or when
 *             the track is frozen.
 *   tracks    no clips and no devices. Kept when armed, when monitoring their
 *             input, or when another track is routed to or from them. A group
 *             goes only when everything inside it goes.
 *   returns   every send to them is all the way down. Kept when a send is
 *             automated, when a clip anywhere has automation (it might move a
 *             send), or when a track is routed to them.
 *   scenes    empty, unnamed and below the last scene that holds a clip.
 *             Empty scenes between clips are often stop rows or spacers, so
 *             they are not touched.
 *   clips     muted (deactivated), in the Session or the Arrangement. Kept
 *             when the track is frozen. Clips in take lanes are takes, not
 *             dead weight, and are never looked at. A track or scene that a
 *             clip leaves empty is not dead weight until the next scan sees
 *             it so.
 *
 * A name that ends with the lock marker protects a track, return, device or
 * clip, and a locked track protects its devices and its clips.
 *
 * The snapshot:
 *
 *   { ownDeviceId, beatsPerBar, tracks: [track], returns: [track], master: track, scenes: [scene] }
 *
 *   beatsPerBar: from the song's time signature, to say in which bar an
 *   Arrangement clip starts; null when Live did not say.
 *
 *   track  = { id, name, isGroup, groupId, armed, monitoring, frozen,
 *              hasClips, hasEnvelopes, inputFrom, outputTo, sends, devices,
 *              mutedClips }
 *            groupId: null for a track outside any group, undefined when
 *            Live did not say. monitoring: 0 In, 1 Auto, 2 Off.
 *            inputFrom / outputTo are routing
 *            names, undefined where Live has no such routing. sends has one
 *            { value, min, automation } per return track, in order.
 *   device = { id, name, parentId, on, automation, enabled, state, chains }
 *            automation, enabled and state describe the on/off switch:
 *            automation 0 none, 1 automated, 2 automated but overridden;
 *            enabled false when a macro or another device drives it; state 2
 *            when it cannot be changed. chains: [{ id, name, devices }],
 *            or null when Live did not say what is inside a rack.
 *   scene  = { id, name, empty, tempo, signature }
 *   clip   = { id, name, where, slotId, scene, start }
 *            Only clips Live called muted are in a track's mutedClips.
 *            where: 'session' (then slotId is its clip slot and scene the
 *            number of its scene, from 1) or 'arrangement' (then start is
 *            where it begins, in beats).
 *
 * Written in ES5, so it loads in [v8] and in the older [js].
 */
var LettingGoRules = (function () {
    'use strict';

    var SEPARATOR = ' > ';

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function text(value) {
        return (value === undefined || value === null) ? '' : String(value);
    }

    function trimEnd(s) {
        return text(s).replace(/\s+$/, '');
    }

    function isLocked(name, marker) {
        var n = trimEnd(name);
        var m = text(marker);
        return m !== '' && n.length >= m.length && n.substring(n.length - m.length) === m;
    }

    function listOf(value) {
        return (value !== null && typeof value === 'object' && typeof value.length === 'number') ? value : [];
    }

    function normalise(options) {
        var o = options || {};
        return {
            devices: o.devices !== false,
            tracks: o.tracks !== false,
            returns: o.returns !== false,
            scenes: o.scenes !== false,
            clips: o.clips !== false,
            lockMarker: hasOwn(o, 'lockMarker') ? text(o.lockMarker) : '*'
        };
    }

    // Does this device, or anything inside it, have the given id?
    function holds(device, id) {
        var chains, i, j, inner;
        if (id === null || id === undefined || !device) { return false; }
        if (text(device.id) === text(id)) { return true; }
        chains = listOf(device.chains);
        for (i = 0; i < chains.length; i++) {
            inner = listOf(chains[i].devices);
            for (j = 0; j < inner.length; j++) {
                if (holds(inner[j], id)) { return true; }
            }
        }
        return false;
    }

    function trackHolds(track, id) {
        var devices = listOf(track && track.devices);
        var i;
        for (i = 0; i < devices.length; i++) {
            if (holds(devices[i], id)) { return true; }
        }
        return false;
    }

    function sort(snapshot, options) {
        var o = normalise(options);
        var snap = snapshot || {};
        var tracks = listOf(snap.tracks);
        var returns = listOf(snap.returns);
        var scenes = listOf(snap.scenes);
        var own = (snap.ownDeviceId === undefined) ? null : snap.ownDeviceId;
        var go = [];
        var stay = [];
        var position = 0;
        var byId = {};
        var everyTrack = tracks.concat(returns);
        var i;

        for (i = 0; i < tracks.length; i++) { byId[text(tracks[i].id)] = tracks[i]; }

        function item(kind, thing, label, why, extra) {
            var out = { kind: kind, id: text(thing.id), label: label, why: why, position: position++ };
            var key;
            for (key in extra) {
                if (hasOwn(extra, key)) { out[key] = extra[key]; }
            }
            return out;
        }

        // ---------------------------------------------------------- devices

        // Why a switched-off device has to stay, or null when it can go.
        function deviceStays(device, host) {
            if (own !== null && holds(device, own)) {
                return text(device.id) === text(own) ? 'this is Letting Go' : 'Letting Go is inside it';
            }
            if (device.name === null || host.name === null) { return 'could not read its name'; }
            if (device.chains === null) { return 'could not read what is inside it'; }
            if (isLocked(device.name, o.lockMarker)) { return 'locked'; }
            if (isLocked(host.name, o.lockMarker)) { return 'its track is locked'; }
            if (device.automation === 1 || device.automation === 2) { return 'its on/off is automated'; }
            if (device.automation !== 0) { return 'could not read its automation'; }
            if (device.enabled === false || device.state === 2) {
                return 'a macro or device drives its on/off';
            }
            if (device.enabled !== true || (device.state !== 0 && device.state !== 1)) {
                return 'could not read its on/off switch';
            }
            if (host.hasEnvelopes === true) { return 'a clip on its track has automation'; }
            if (host.hasEnvelopes !== false) { return 'could not read the clips on its track'; }
            if (host.frozen === true) { return 'its track is frozen'; }
            if (host.frozen !== false) { return 'could not read its track'; }
            return null;
        }

        function sortDevices(host, devices, trail) {
            var list = listOf(devices);
            var d, chains, j, k, label, why, extra;
            for (j = 0; j < list.length; j++) {
                d = list[j];
                label = trail + SEPARATOR + text(d.name);
                if (d.on === false) {
                    why = deviceStays(d, host);
                    extra = { parentId: text(d.parentId), hostId: text(host.id) };
                    if (why === null) {
                        go.push(item('device', d, label, 'switched off', extra));
                        continue;       // what is inside a rack goes with the rack
                    }
                    stay.push(item('device', d, label, why, extra));
                }
                chains = listOf(d.chains);
                for (k = 0; k < chains.length; k++) {
                    sortDevices(host, chains[k].devices, label + SEPARATOR + text(chains[k].name));
                }
            }
        }

        // ----------------------------------------------------------- tracks

        function lockedGroupAbove(track) {
            var guard = 0;
            var group = hasOwn(byId, text(track.groupId)) ? byId[text(track.groupId)] : null;
            while (group && guard <= tracks.length) {
                if (isLocked(group.name, o.lockMarker)) { return true; }
                group = hasOwn(byId, text(group.groupId)) ? byId[text(group.groupId)] : null;
                guard++;
            }
            return false;
        }

        // Is another track routed to or from this one? Returns the reason.
        // Routing is compared by name, which is all Live gives; two tracks
        // with one name can only make this keep more than it has to.
        function routedReason(track) {
            var j, other;
            for (j = 0; j < everyTrack.length; j++) {
                other = everyTrack[j];
                if (other === track) { continue; }
                if (other.outputTo === null || other.inputFrom === null) {
                    return 'could not read the routing of ' + text(other.name);
                }
                if (other.outputTo !== undefined && text(other.outputTo) === text(track.name)) {
                    return text(other.name) + ' plays into it';
                }
                if (other.inputFrom !== undefined && text(other.inputFrom) === text(track.name)) {
                    return text(other.name) + ' takes its input from it';
                }
            }
            return null;
        }

        function trackStays(track) {
            if (track.name === null) { return 'could not read its name'; }
            if (track.groupId === undefined) { return 'could not read its group'; }
            if (isLocked(track.name, o.lockMarker)) { return 'locked'; }
            if (lockedGroupAbove(track)) { return 'its group is locked'; }
            if (track.armed === true) { return 'armed for recording'; }
            if (track.armed !== false) { return 'could not read its arm button'; }
            if (track.monitoring === 0) { return 'monitoring its input'; }
            if (track.monitoring !== 1 && track.monitoring !== 2) { return 'could not read its monitoring'; }
            return routedReason(track);
        }

        function sortTracks() {
            var verdict = {};     // id -> { goes, why } for every candidate
            var children = {};    // group id -> [track]
            var found = [];
            var groupsKnown = true;   // did every track say which group it is in?
            var j, t, kids, k, allGo, why, rescued, top, goes;

            for (j = 0; j < tracks.length; j++) {
                t = tracks[j];
                if (t.groupId === undefined) { groupsKnown = false; }
                if (t.groupId !== null && t.groupId !== undefined) {
                    if (!hasOwn(children, text(t.groupId))) { children[text(t.groupId)] = []; }
                    children[text(t.groupId)].push(t);
                }
            }

            // Live lists a group before what it holds, so going backwards
            // settles every track before the group around it.
            for (j = tracks.length - 1; j >= 0; j--) {
                t = tracks[j];
                if (listOf(t.devices).length !== 0 || t.devices === null) { continue; }
                if (t.isGroup === true) {
                    kids = hasOwn(children, text(t.id)) ? children[text(t.id)] : [];
                    allGo = true;
                    for (k = 0; k < kids.length; k++) {
                        if (!(hasOwn(verdict, text(kids[k].id)) && verdict[text(kids[k].id)].goes)) { allGo = false; }
                    }
                    if (!allGo) { continue; }
                    // Deleting a group deletes what is in it, so a group can
                    // only go when every track's group is known for certain.
                    why = !groupsKnown ? 'could not read which tracks are in it'
                        : ((t.name === null) ? 'could not read its name'
                            : (isLocked(t.name, o.lockMarker) ? 'locked'
                                : (lockedGroupAbove(t) ? 'its group is locked' : null)));
                    verdict[text(t.id)] = {
                        goes: why === null,
                        why: why === null ? (kids.length ? 'everything in it is going' : 'nothing in it') : why
                    };
                } else if (t.isGroup === false) {
                    if (t.hasClips === true) { continue; }
                    why = (t.hasClips === false) ? trackStays(t) : 'could not read its clips';
                    verdict[text(t.id)] = { goes: why === null, why: why === null ? 'no clips, no devices' : why };
                }
            }

            // Live will not delete its last track. If everything would go,
            // the first track, or the first group with all it holds, stays.
            rescued = {};
            allGo = tracks.length > 0;
            for (j = 0; j < tracks.length; j++) {
                if (!(hasOwn(verdict, text(tracks[j].id)) && verdict[text(tracks[j].id)].goes)) { allGo = false; }
            }
            if (allGo) {
                top = text(tracks[0].id);
                rescued[top] = true;
                for (j = 1; j < tracks.length; j++) {
                    if (hasOwn(rescued, text(tracks[j].groupId))) { rescued[text(tracks[j].id)] = true; }
                }
            }

            // Live will not delete the only track left in a group (found in
            // Live 12.4: "Couldn't delete track"). So when a group stays and
            // every track in it would go, the first one stays with it. Going
            // down the list settles a group before the groups inside it.
            goes = function (track) {
                var id = text(track.id);
                return hasOwn(verdict, id) && verdict[id].goes && !hasOwn(rescued, id);
            };
            for (j = 0; j < tracks.length; j++) {
                t = tracks[j];
                if (t.isGroup !== true || goes(t)) { continue; }
                kids = hasOwn(children, text(t.id)) ? children[text(t.id)] : [];
                allGo = kids.length > 0;
                for (k = 0; k < kids.length; k++) {
                    if (!goes(kids[k])) { allGo = false; }
                }
                if (allGo) { verdict[text(kids[0].id)] = { goes: false, why: 'Live needs a track in its group' }; }
            }

            for (j = 0; j < tracks.length; j++) {
                t = tracks[j];
                if (!hasOwn(verdict, text(t.id))) { continue; }
                found.push(t);
                if (hasOwn(rescued, text(t.id))) {
                    stay.push(item(t.isGroup ? 'group' : 'track', t, (t.isGroup ? 'Group ' : 'Track ') + text(t.name),
                        'Live needs at least one track', { hostId: text(t.id) }));
                } else if (verdict[text(t.id)].goes) {
                    go.push(item(t.isGroup ? 'group' : 'track', t, (t.isGroup ? 'Group ' : 'Track ') + text(t.name),
                        verdict[text(t.id)].why, { hostId: text(t.id) }));
                } else {
                    stay.push(item(t.isGroup ? 'group' : 'track', t, (t.isGroup ? 'Group ' : 'Track ') + text(t.name),
                        verdict[text(t.id)].why, { hostId: text(t.id) }));
                }
            }
            return found;
        }

        // ---------------------------------------------------------- returns

        // Returns the ids of the return tracks that go.
        function sortReturns() {
            var gone = {};
            var r, j, k, t, send, used, why, routed;
            for (j = 0; j < returns.length; j++) {
                r = returns[j];
                used = false;
                why = null;
                for (k = 0; k < everyTrack.length && !used; k++) {
                    t = everyTrack[k];
                    if (t === r) { continue; }
                    send = listOf(t.sends)[j];
                    if (!send || typeof send.value !== 'number' || typeof send.min !== 'number') {
                        if (why === null) { why = 'could not read the send from ' + text(t.name); }
                    } else if (send.value > send.min) {
                        used = true;
                    } else if (send.automation === 1 || send.automation === 2) {
                        if (why === null || why.indexOf('could not') === 0) {
                            why = 'the send from ' + text(t.name) + ' is automated';
                        }
                    } else if (send.automation !== 0) {
                        if (why === null) { why = 'could not read the send from ' + text(t.name); }
                    }
                }
                if (used) { continue; }      // in use: not dead weight at all

                if (own !== null && trackHolds(r, own)) {
                    why = 'Letting Go is on it';
                } else if (r.name === null) {
                    why = 'could not read its name';
                } else if (isLocked(r.name, o.lockMarker)) {
                    why = 'locked';
                } else if (why === null) {
                    for (k = 0; k < tracks.length && why === null; k++) {
                        if (tracks[k].isGroup === true) { continue; }
                        if (tracks[k].hasEnvelopes === true) {
                            why = 'a clip on ' + text(tracks[k].name) + ' has automation';
                        } else if (tracks[k].hasEnvelopes !== false) {
                            why = 'could not read the clips on ' + text(tracks[k].name);
                        }
                    }
                    if (why === null) {
                        routed = routedReason(r);
                        if (routed !== null) { why = routed; }
                    }
                }

                if (why === null) {
                    gone[text(r.id)] = true;
                    go.push(item('return', r, 'Return ' + text(r.name), 'nothing sends to it', { hostId: text(r.id) }));
                } else {
                    stay.push(item('return', r, 'Return ' + text(r.name), why, { hostId: text(r.id) }));
                }
            }
            return gone;
        }

        // ----------------------------------------------------------- scenes

        function sortScenes() {
            var last = -1;
            var found = [];
            var j, s, why, allGo;
            for (j = 0; j < scenes.length; j++) {
                if (scenes[j].empty !== true) { last = j; }
            }
            for (j = last + 1; j < scenes.length; j++) {
                s = scenes[j];
                why = null;
                if (s.name === null) {
                    why = 'could not read its name';
                } else if (trimEnd(s.name) !== '') {
                    why = 'it has a name';
                } else if (s.tempo === true || s.signature === true) {
                    why = 'it sets a tempo or time signature';
                } else if (s.tempo !== false || s.signature !== false) {
                    why = 'could not read its tempo';
                }
                found.push({ scene: s, number: j + 1, why: why });
            }
            // Live will not delete its last scene.
            allGo = found.length === scenes.length && scenes.length > 0;
            for (j = 0; j < found.length; j++) {
                if (found[j].why !== null) { allGo = false; }
            }
            if (allGo) { found[0].why = 'Live needs at least one scene'; }
            for (j = 0; j < found.length; j++) {
                if (found[j].why === null) {
                    go.push(item('scene', found[j].scene, 'Scene ' + found[j].number, 'empty, below the last clip', {}));
                } else {
                    stay.push(item('scene', found[j].scene, 'Scene ' + found[j].number, found[j].why, {}));
                }
            }
        }

        // ------------------------------------------------------------ clips

        // Why a muted clip has to stay, or null when it can go.
        function clipStays(clip, host) {
            if (clip.name === null || host.name === null) { return 'could not read its name'; }
            if (isLocked(clip.name, o.lockMarker)) { return 'locked'; }
            if (isLocked(host.name, o.lockMarker)) { return 'its track is locked'; }
            if (host.frozen === true) { return 'its track is frozen'; }
            if (host.frozen !== false) { return 'could not read its track'; }
            return null;
        }

        // "scene 3" or "bar 17": where to look for the clip. Bars are counted
        // with the song's time signature, as if it never changed.
        function placeOf(clip) {
            var perBar = snap.beatsPerBar;
            if (clip.where === 'session') { return 'scene ' + clip.scene; }
            if (typeof clip.start !== 'number' || !isFinite(clip.start)) { return 'Arrangement'; }
            if (typeof perBar === 'number' && isFinite(perBar) && perBar > 0) {
                return 'bar ' + (Math.floor(clip.start / perBar + 1e-9) + 1);
            }
            return 'beat ' + (Math.floor(clip.start + 1e-9) + 1);
        }

        function sortClips(host) {
            var list = listOf(host.mutedClips);
            var j, clip, session, label, why, extra;
            for (j = 0; j < list.length; j++) {
                clip = list[j];
                session = clip.where === 'session';
                // Without knowing where a clip is there is no way to remove
                // that clip and no other, so it is not listed at all.
                if (!session && clip.where !== 'arrangement') { continue; }
                if (session && (clip.slotId === null || clip.slotId === undefined)) { continue; }
                label = text(host.name) + SEPARATOR + (trimEnd(clip.name) || 'Clip') + ' (' + placeOf(clip) + ')';
                extra = { hostId: text(host.id), where: clip.where };
                if (session) { extra.slotId = text(clip.slotId); }
                why = clipStays(clip, host);
                if (why === null) {
                    go.push(item('clip', clip, label, 'muted', extra));
                } else {
                    stay.push(item('clip', clip, label, why, extra));
                }
            }
        }

        // --------------------------------------------------------- in order

        var goneReturns = o.returns ? sortReturns() : {};

        if (o.devices) {
            for (i = 0; i < tracks.length; i++) {
                sortDevices(tracks[i], tracks[i].devices, text(tracks[i].name));
            }
            for (i = 0; i < returns.length; i++) {
                // A return that goes takes its devices with it.
                if (!hasOwn(goneReturns, text(returns[i].id))) {
                    sortDevices(returns[i], returns[i].devices, text(returns[i].name));
                }
            }
            if (snap.master) { sortDevices(snap.master, snap.master.devices, text(snap.master.name) || 'Main'); }
        }
        if (o.tracks) { sortTracks(); }
        if (o.scenes) { sortScenes(); }
        if (o.clips) {
            for (i = 0; i < tracks.length; i++) { sortClips(tracks[i]); }
        }

        go.sort(inListOrder);
        stay.sort(inListOrder);
        return { go: go, stay: stay };
    }

    // Devices first, then tracks and groups, returns, scenes, clips; each in
    // the order of the set. Clips come last: there can be hundreds.
    var KIND_ORDER = { device: 0, track: 1, group: 1, 'return': 2, scene: 3, clip: 4 };

    function inListOrder(a, b) {
        return (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (a.position - b.position);
    }

    /**
     * "Bass > EQ Eight: switched off", one line of the list in the device.
     * The list is narrow and the reason comes last, so a device inside racks
     * is shown by its track and its own name: "Bass > ... > EQ Eight". The
     * whole way is still in `label`, and a click on the line shows the device.
     */
    function line(entry) {
        var parts = text(entry.label).split(SEPARATOR);
        var where = parts.length > 2
            ? parts[0] + SEPARATOR + '...' + SEPARATOR + parts[parts.length - 1]
            : text(entry.label);
        return where + ': ' + entry.why;
    }

    /** { device: 2, track: 1, ... } for a list of items; groups count as tracks. */
    function count(items) {
        var out = { device: 0, track: 0, 'return': 0, scene: 0, clip: 0, total: 0 };
        var i, kind;
        for (i = 0; i < items.length; i++) {
            kind = items[i].kind === 'group' ? 'track' : items[i].kind;
            out[kind]++;
            out.total++;
        }
        return out;
    }

    return { sort: sort, line: line, count: count, isLocked: isLocked, holds: holds };
}());

if (typeof module !== 'undefined' && module.exports) {
    module.exports = LettingGoRules;
}

// ===== letting_go.js =====
/*
 * Letting Go: the Live API layer.
 *
 * Reads the set into the picture rules.js works from, shows what the rules
 * found, and removes what the user agreed to. All decisions about what is
 * dead weight live in rules.js; this file only talks to Live.
 *
 * Everything from Max (LiveAPI, post, the outlets) is handed in through
 * `env`, so the same code runs inside the device and, against a fake Live, in
 * the Node tests. The bottom of the file is the part Max sees: the message
 * handlers of the [v8] object.
 *
 * Nothing here runs by itself. There are no observers and no timers:
 *
 *   Scan     reads the set and fills the two lists. It changes nothing.
 *   Let go   reads the set again, and removes only what was on the list AND
 *            still qualifies this instant. Something that changed since the
 *            scan (a device switched back on, automation drawn on its on/off)
 *            is left alone.
 *
 * How it reads Live:
 *
 *   A device's on/off switch is its first parameter, "Device On". The rules
 *   need three things about it: automation_state (is it automated), and
 *   is_enabled and state (does a macro or another device drive it).
 *
 *   Live lets a device ask a clip "do you have any automation" (has_envelopes)
 *   but not which control that automation moves. So a clip with automation
 *   protects every switched-off device on its track.
 *
 *   A clip whose activator is off reads `muted` 1. Every clip in a clip slot
 *   and in the Arrangement is asked; clips in take lanes are not.
 *
 *   A read that fails comes back as null, never as a guess: the rules keep
 *   anything they are not sure about. Lists are read twice, as a count and as
 *   ids, and count as read only when the two agree.
 *
 *   What a scan costs is not the reading but the aiming: turning the reader
 *   to another object takes far longer than reading a property from the one
 *   it is on (see aim). So each reader below asks an object everything it
 *   wants to know before it moves on to what is inside, a scan aims at each
 *   object once, and it gets there by the object's place in the set.
 *
 * How it removes: by identity. Just before each deletion the thing's place is
 * looked up again from its id, so a deletion can never land on a neighbour.
 * A Session clip goes through its slot, and only while that slot still holds
 * that very clip; an Arrangement clip is handed to its track by id.
 * Every deletion of one "Let go" is made in the same call; Live folds what
 * one call changes into a single undo step.
 *
 * Written in ES5, like rules.js, so it loads in [v8] and in the older [js].
 */
var LG_RULES = (typeof LettingGoRules !== 'undefined')
    ? LettingGoRules
    : require('./rules.js');

function createLettingGo(env) {
    'use strict';

    var LiveAPI = env.LiveAPI;
    var rules = env.rules || LG_RULES;
    var log = env.post || function () {};
    var showStatus = env.status || function () {};
    var showList = env.show || function () {};
    var now = env.now || function () { return new Date().getTime(); };
    var trace = (typeof env.trace === 'function') ? env.trace : null;   // see "diagnostics"

    // The device's controls send numbers; these are what the numbers mean.
    var LOCK_MARKERS = ['*', '!', '~', '+', ''];   // the Lock menu; '' is "no lock"
    var VIEWS = ['go', 'stay'];                    // the tab above the list
    var ON_OFF = 'Device On';                      // Live's name for a device's on/off switch

    var settings = { devices: true, tracks: true, returns: true, scenes: true, clips: true, lockMarker: '*' };
    var view = 'go';

    var ready = false;
    var song = null;        // live_set, for its lists and for deleting
    var reader = null;      // one reusable object for every read by id
    var reading = false;    // true while readSet runs
    var aimed = null;       // while reading: the id the reader is aimed at
    var locator = null;     // for paths: this device, the view
    var snapshot = null;    // the set as last read
    var found = null;       // what the rules made of it: { go, stay }
    var rawRoutings = [];   // trace build only: what Live really sent for routings
    var stats = { scans: 0, lastMs: 0, removed: 0, lastRemoved: 0 };

    // -------------------------------------------------------- small helpers

    function noop() {}

    // Lists arrive from Max as arrays, but not necessarily as instances of
    // this script's own Array, so go by shape.
    function isList(value) {
        return value !== null && typeof value === 'object' && typeof value.length === 'number';
    }

    function first(value) {
        return isList(value) ? value[0] : value;
    }

    function joinFrom(list, start) {
        var parts = [];
        var i;
        for (i = start; i < list.length; i++) { parts.push(String(list[i])); }
        return parts.join(' ');
    }

    function pick(list, value, fallback) {
        var n;
        if (typeof value === 'string' && list.indexOf(value) !== -1) { return value; }
        n = parseInt(value, 10);
        return (n >= 0 && n < list.length) ? list[n] : fallback;
    }

    // A finite number, or null when Live sent anything else.
    function toNumber(value) {
        var v = first(value);
        var n;
        if (v === undefined || v === null || v === '') { return null; }
        n = Number(v);
        return (typeof n === 'number' && isFinite(n)) ? n : null;
    }

    // ["id", 4, "id", 9] -> ["4", "9"]. An id of 0 is Live's "nothing".
    function parseIds(list) {
        var ids = [];
        var i;
        if (!isList(list)) { return ids; }
        for (i = 0; i < list.length - 1; i++) {
            if (list[i] === 'id' && String(list[i + 1]) !== '0') { ids.push(String(list[i + 1])); }
        }
        return ids;
    }

    // Live's bridge writes a quote inside a name as &quot;, and some routes
    // hand a name back wrapped in quotes. Undo both.
    function decodeName(raw) {
        var s = String(raw);
        var inner;
        if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
            inner = s.substring(1, s.length - 1);
            if (inner.indexOf('"') === -1) { s = inner; }
        }
        return s.split('&quot;').join('"');
    }

    // The reader, aimed at the object with this id; throws when Live has no
    // such object. That matters: asked about nothing, Live does not fail, it
    // answers 1 to every question and 0 to every count, which reads like an
    // empty list.
    //
    // Measured in Live 12.4 on a set of 550 devices: aiming by id takes
    // 0.7 ms and by path ("live_set tracks 3 devices 0") 0.1 ms, while reading
    // a property takes 0.04 ms. So during a scan the reader is not moved when
    // it is on the object already, and goes by `path`, the object's place in
    // the set, when the caller knows it. The id stays the judge: a path that
    // leads anywhere else is dropped for the id. Outside a scan the reader
    // always aims afresh and by id, since the set may have changed.
    function aim(id, path) {
        var key = String(parseInt(id, 10));
        if (reading && aimed === key) { return reader; }
        aimed = null;
        if (reading && path) {
            reader.goto(path);
            if (String(reader.id) === key) {
                aimed = key;
                return reader;
            }
        }
        reader.id = parseInt(id, 10);
        if (String(reader.id) !== key) { throw new Error('Live has nothing with the id ' + key); }
        aimed = key;
        return reader;
    }

    // Before reading a child: turn the reader to it by its place. Whatever
    // reads it next finds the reader there, or says that it could not read.
    function step(id, path) {
        try {
            aim(id, path);
        } catch (e) {
            // the readers report it
        }
    }

    // ------------------------------------------------------ reading Live
    //
    // Each reader returns null when Live did not give a usable answer.

    function number(id, property) {
        try {
            return toNumber(aim(id).get(property));
        } catch (e) {
            return null;
        }
    }

    function flag(id, property) {
        var n = number(id, property);
        return (n === 1) ? true : ((n === 0) ? false : null);
    }

    function nameOf(id) {
        var value;
        try {
            value = aim(id).get('name');
        } catch (e) {
            return null;
        }
        if (value === undefined || value === null) { return null; }
        return decodeName(isList(value) ? joinFrom(value, 0) : value);
    }

    // The ids of a list of children. Read as a count and as ids; null unless
    // the two agree, so a failed read is never mistaken for an empty list.
    function idsVia(api, property) {
        var count, list;
        try {
            count = toNumber(api.getcount(property));
            list = parseIds(api.get(property));
        } catch (e) {
            return null;
        }
        return (count !== null && count === list.length) ? list : null;
    }

    function ids(id, property) {
        try {
            return idsVia(aim(id), property);
        } catch (e) {
            return null;
        }
    }

    // A single child, such as a track's mixer_device: its id, or null.
    function child(id, property) {
        var list;
        try {
            list = parseIds(aim(id).get(property));
        } catch (e) {
            return null;
        }
        return list.length === 1 ? list[0] : null;
    }

    // The group a track is in: its id, null for "not in a group", and
    // undefined when Live's answer was not the plain ["id", n] it should be.
    // The difference matters: a group is only ever removed when it is
    // certain that nothing is left inside it.
    function groupOf(id) {
        var value, n;
        try {
            value = aim(id).get('group_track');
        } catch (e) {
            return undefined;
        }
        if (!isList(value) || value.length !== 2 || value[0] !== 'id') { return undefined; }
        n = toNumber(value[1]);
        if (n === null) { return undefined; }
        return (n === 0) ? null : String(n);
    }

    // The name shown in a routing chooser ("Master", "Ext. In", a track's
    // name). Live sends the routing as JSON text.
    function routing(id, property) {
        var value, raw, parsed;
        try {
            value = aim(id).get(property);
            raw = !isList(value) ? value : (value.length === 1 ? value[0] : joinFrom(value, 0));
            if (trace && rawRoutings.length < 12) { rawRoutings.push({ property: property, raw: String(raw).substring(0, 300) }); }
            parsed = (typeof raw === 'string') ? JSON.parse(raw) : raw;
            if (parsed && typeof parsed === 'object' && parsed[property]) { parsed = parsed[property]; }
            if (parsed && typeof parsed === 'object' && parsed.display_name !== undefined && parsed.display_name !== null) {
                return String(parsed.display_name);
            }
        } catch (e) {
            // falls through to "could not read"
        }
        return null;
    }

    // The devices with these ids (the `devices` of a track or chain, read by
    // whoever was aimed at it); null when that list could not be read.
    // `parentPath` is where that track or chain is: "live_set tracks 3".
    function readDevices(list, parentId, parentPath) {
        var out = [];
        var i;
        if (list === null) { return null; }
        for (i = 0; i < list.length; i++) { out.push(readDevice(list[i], parentId, parentPath + ' devices ' + i)); }
        return out;
    }

    function readChains(chains, returnChains, devicePath) {
        var out = [];
        var all, i, path, name, devices;
        if (chains === null || returnChains === null) { return null; }
        all = chains.concat(returnChains);
        for (i = 0; i < all.length; i++) {
            path = devicePath + (i < chains.length ? ' chains ' + i : ' return_chains ' + (i - chains.length));
            step(all[i], path);
            name = nameOf(all[i]) || '';
            devices = readDevices(ids(all[i], 'devices'), all[i], path);
            if (devices === null) { return null; }
            out.push({ id: all[i], name: name, devices: devices });
        }
        return out;
    }

    function readDevice(deviceId, parentId, path) {
        var device = {
            id: deviceId,
            name: null,
            parentId: parentId,
            on: null,
            automation: null,
            enabled: null,
            state: null,
            chains: []
        };
        var active, racks, chains, returnChains, parameters, value;

        // First all that is asked of the device itself (see aim).
        step(deviceId, path);
        device.name = nameOf(deviceId);
        active = flag(deviceId, 'is_active');
        racks = flag(deviceId, 'can_have_chains');
        chains = (racks === true) ? ids(deviceId, 'chains') : null;
        returnChains = (racks === true) ? ids(deviceId, 'return_chains') : null;
        parameters = (active === true) ? null : ids(deviceId, 'parameters');

        if (active === true) {
            // Live calls a device active only when it and every rack around
            // it is switched on, so there is no need to look at its switch.
            // Anything else ("off", or no answer) is settled by the switch.
            device.on = true;
        } else if (parameters !== null && parameters.length) {
            step(parameters[0], path + ' parameters 0');
            value = number(parameters[0], 'value');
            if (value !== null && value !== 0) {
                device.on = true;
            } else if (value === 0 && nameOf(parameters[0]) === ON_OFF) {
                // Only now is it certain that this is a switched-off device.
                device.on = false;
                device.automation = number(parameters[0], 'automation_state');
                device.enabled = flag(parameters[0], 'is_enabled');
                device.state = number(parameters[0], 'state');
            }
        }

        if (racks === true) {
            device.chains = readChains(chains, returnChains, path);
        } else if (racks === null) {
            device.chains = null;
        }
        return device;
    }

    // The take lanes of a track. Live 12.2 added them; an older Live has no
    // such list, which its own description of a track shows. [] then, and
    // null when neither the list nor that description could be read.
    function takeLanes(id) {
        var lanes = ids(id, 'take_lanes');
        var info;
        if (lanes !== null) { return lanes; }
        try {
            info = aim(id).info;
        } catch (e) {
            return null;
        }
        if (isList(info)) { info = joinFrom(info, 0); }
        if (typeof info !== 'string' || info.indexOf('arrangement_clips') === -1) { return null; }
        return (info.indexOf('take_lanes') === -1) ? [] : null;
    }

    // One clip, with the reader on it: is it muted, and does it have any
    // automation? A muted clip is written down for the rules with what they
    // need to name it. Returns has_envelopes: true, false or null; with
    // `known` (automation was already found on this track) it is not asked.
    function readClip(id, track, where, slotId, scene, known) {
        var muted = flag(id, 'muted');
        var envelopes = known ? true : flag(id, 'has_envelopes');
        if (muted === true) {
            track.mutedClips.push({
                id: id,
                name: nameOf(id),
                where: where,
                slotId: slotId,
                scene: scene,
                start: (where === 'arrangement') ? number(id, 'start_time') : null
            });
        }
        return envelopes;
    }

    function readClips(track, path) {
        // The three lists first, while the reader is on the track (see aim).
        var slots = ids(track.id, 'clip_slots');
        var arrangement = ids(track.id, 'arrangement_clips');
        var lanes = takeLanes(track.id);
        var sure = slots !== null && arrangement !== null;
        var hasClips = false;
        var hasEnvelopes = false;
        var i, j, has, clip, envelopes, taken;

        // Every clip in a slot and in the Arrangement is looked at, also once
        // automation has been found: each has to say whether it is muted.
        for (i = 0; slots !== null && i < slots.length; i++) {
            step(slots[i], path + ' clip_slots ' + i);
            has = flag(slots[i], 'has_clip');
            if (has === null) { sure = false; }
            if (has !== true) { continue; }
            hasClips = true;
            clip = child(slots[i], 'clip');
            if (clip === null) { sure = false; continue; }
            step(clip, path + ' clip_slots ' + i + ' clip');
            envelopes = readClip(clip, track, 'session', slots[i], i + 1, hasEnvelopes);
            if (envelopes === null) { sure = false; }
            if (envelopes === true) { hasEnvelopes = true; }
        }
        for (i = 0; arrangement !== null && i < arrangement.length; i++) {
            hasClips = true;
            step(arrangement[i], path + ' arrangement_clips ' + i);
            envelopes = readClip(arrangement[i], track, 'arrangement', null, null, hasEnvelopes);
            if (envelopes === null) { sure = false; }
            if (envelopes === true) { hasEnvelopes = true; }
        }
        // Take lanes hold takes. They count as clips and their automation
        // counts, but they are never asked whether they are muted.
        if (!hasEnvelopes) {
            if (lanes === null) { sure = false; }
            for (i = 0; lanes !== null && i < lanes.length && !hasEnvelopes; i++) {
                step(lanes[i], path + ' take_lanes ' + i);
                taken = ids(lanes[i], 'arrangement_clips');
                if (taken === null) { sure = false; continue; }
                for (j = 0; j < taken.length && !hasEnvelopes; j++) {
                    hasClips = true;
                    step(taken[j], path + ' take_lanes ' + i + ' arrangement_clips ' + j);
                    envelopes = flag(taken[j], 'has_envelopes');
                    if (envelopes === null) { sure = false; }
                    if (envelopes === true) { hasEnvelopes = true; }
                }
            }
        }
        // "Yes" is certain as soon as one is seen; "no" only when every read worked.
        track.hasClips = hasClips ? true : (sure ? false : null);
        track.hasEnvelopes = hasEnvelopes ? true : (sure ? false : null);
    }

    // `mixer` is the id of the track's mixer_device, or null.
    function readSends(mixer, path) {
        var out = [];
        var list, i;
        if (mixer === null) { return null; }
        step(mixer, path);
        list = ids(mixer, 'sends');
        if (list === null) { return null; }
        for (i = 0; i < list.length; i++) {
            step(list[i], path + ' sends ' + i);
            out.push({
                value: number(list[i], 'value'),
                min: number(list[i], 'min'),
                automation: number(list[i], 'automation_state')
            });
        }
        return out;
    }

    // kind: 'track', 'return' or 'master'; path: "live_set tracks 3"
    function readTrack(id, kind, path) {
        var track = {
            id: id,
            name: null,
            isGroup: false,
            groupId: null,
            armed: false,
            monitoring: 2,
            frozen: false,
            hasClips: false,
            hasEnvelopes: false,
            inputFrom: undefined,
            outputTo: undefined,
            sends: [],
            devices: null,
            mutedClips: []
        };
        var mixer = null;
        var canArm, devices;

        // First all that is asked of the track itself (see aim) ...
        step(id, path);
        track.name = nameOf(id);
        if (kind === 'track') {
            track.isGroup = flag(id, 'is_foldable');
            track.groupId = groupOf(id);
            if (track.isGroup === false) {
                canArm = flag(id, 'can_be_armed');
                track.armed = (canArm === false) ? false : ((canArm === true) ? flag(id, 'arm') : null);
                track.monitoring = number(id, 'current_monitoring_state');
                track.frozen = flag(id, 'is_frozen');
                track.inputFrom = routing(id, 'input_routing_type');
            } else if (track.isGroup === null) {
                track.armed = null;
                track.monitoring = null;
                track.frozen = null;
                track.hasClips = null;
                track.hasEnvelopes = null;
            }
        }
        if (kind !== 'master') {
            track.outputTo = routing(id, 'output_routing_type');
            mixer = child(id, 'mixer_device');
        }
        devices = ids(id, 'devices');

        // ... then what hangs off it: its clips, its sends, its devices.
        if (kind === 'track' && track.isGroup === false) { readClips(track, path); }
        if (kind !== 'master') { track.sends = readSends(mixer, path + ' mixer_device'); }
        track.devices = readDevices(devices, id, path);
        return track;
    }

    function ownDeviceId() {
        var id;
        try {
            locator.goto('this_device');
            id = toNumber(locator.id);
            return (id === null || id === 0) ? null : String(id);
        } catch (e) {
            return null;
        }
    }

    function readSet() {
        reading = true;
        aimed = null;
        try {
            return readAll();
        } finally {
            reading = false;
            aimed = null;
        }
    }

    // How many beats a bar has, from the song's time signature; null when
    // Live did not say. Only used to say in which bar a clip starts.
    function beatsPerBar() {
        var top, bottom;
        try {
            top = toNumber(song.get('signature_numerator'));
            bottom = toNumber(song.get('signature_denominator'));
        } catch (e) {
            return null;
        }
        return (top !== null && bottom !== null && top > 0 && bottom > 0) ? top * 4 / bottom : null;
    }

    function readAll() {
        var out = {
            ownDeviceId: ownDeviceId(), beatsPerBar: beatsPerBar(), tracks: [], returns: [], master: null, scenes: []
        };
        var tracks = idsVia(song, 'tracks');
        var returns = idsVia(song, 'return_tracks');
        var scenes = idsVia(song, 'scenes');
        var master = parseIds(song.get('master_track'));
        var i;
        if (tracks === null || returns === null || scenes === null) {
            throw new Error('Live did not list the tracks, returns or scenes');
        }
        rawRoutings = [];
        for (i = 0; i < tracks.length; i++) { out.tracks.push(readTrack(tracks[i], 'track', 'live_set tracks ' + i)); }
        for (i = 0; i < returns.length; i++) { out.returns.push(readTrack(returns[i], 'return', 'live_set return_tracks ' + i)); }
        if (master.length === 1) { out.master = readTrack(master[0], 'master', 'live_set master_track'); }
        for (i = 0; i < scenes.length; i++) {
            step(scenes[i], 'live_set scenes ' + i);
            out.scenes.push({
                id: scenes[i],
                name: nameOf(scenes[i]),
                empty: flag(scenes[i], 'is_empty'),
                tempo: flag(scenes[i], 'tempo_enabled'),
                signature: flag(scenes[i], 'time_signature_enabled')
            });
        }
        return out;
    }

    // ---------------------------------------------------------- diagnostics

    // Only the trace build of the device passes a `trace` function (see
    // build.js); the normal one does not, and none of this runs. The trace
    // build also scans once as it loads, so dropping it on a track is enough
    // to learn what Live reports. A scan changes nothing.
    // Trace build only: Live's raw answers to the questions a scan asks, for
    // the first few tracks, so the real formats can be compared with what
    // the readers above expect. It reads, and changes nothing.
    function probe(set) {
        var out = [];
        var i, track, list, first;

        function ask(id, what, property, counted) {
            var entry = { what: what, property: property };
            var api;
            try {
                api = aim(id);
                entry.get = (property === 'info') ? api.info : api.get(property);
                entry.get = JSON.stringify(entry.get);
                if (entry.get !== undefined && entry.get.length > 260) { entry.get = entry.get.substring(0, 260) + ' ...'; }
            } catch (e) {
                entry.getError = String(e);
            }
            if (counted) {
                try { entry.count = aim(id).getcount(property); } catch (e2) { entry.countError = String(e2); }
            }
            out.push(entry);
        }

        function askAll(id, what, properties, counted) {
            var k;
            for (k = 0; k < properties.length; k++) { ask(id, what, properties[k], counted); }
        }

        try {
            reader.goto('live_set');
            first = String(reader.id);
            askAll(first, 'song', ['tracks', 'return_tracks', 'scenes'], true);
            ask(first, 'song', 'master_track', false);
            for (i = 0; i < set.tracks.length && i < 6; i++) {
                track = set.tracks[i];
                askAll(track.id, 'track ' + i, ['name', 'is_foldable', 'group_track', 'can_be_armed', 'arm',
                    'current_monitoring_state', 'is_frozen', 'input_routing_type', 'output_routing_type',
                    'mixer_device', 'info'], false);
                askAll(track.id, 'track ' + i, ['devices', 'clip_slots', 'arrangement_clips', 'take_lanes'], true);
                list = ids(track.id, 'clip_slots');
                if (list && list.length) { askAll(list[0], 'track ' + i + ' slot 0', ['has_clip', 'clip'], false); }
                list = ids(track.id, 'arrangement_clips');
                if (list && list.length) { ask(list[0], 'track ' + i + ' arrangement clip 0', 'has_envelopes', false); }
                first = child(track.id, 'mixer_device');
                if (first !== null) {
                    ask(first, 'track ' + i + ' mixer', 'sends', true);
                    list = ids(first, 'sends');
                    if (list && list.length) { askAll(list[0], 'track ' + i + ' send 0', ['value', 'min', 'automation_state'], false); }
                }
                list = ids(track.id, 'devices');
                if (list && list.length) {
                    askAll(list[0], 'track ' + i + ' device 0', ['name', 'class_name', 'can_have_chains'], false);
                    ask(list[0], 'track ' + i + ' device 0', 'parameters', true);
                    list = ids(list[0], 'parameters');
                    if (list && list.length) {
                        askAll(list[0], 'track ' + i + ' device 0 parameter 0',
                            ['name', 'value', 'automation_state', 'is_enabled', 'state'], false);
                    }
                }
            }
            for (i = 0; i < set.scenes.length && i < 2; i++) {
                askAll(set.scenes[i].id, 'scene ' + i, ['name', 'is_empty', 'tempo_enabled', 'time_signature_enabled'], false);
            }
        } catch (e3) {
            out.push({ what: 'probe', error: String(e3) });
        }
        return out;
    }

    function note(event, detail) {
        if (!trace) { return; }
        detail = detail || {};
        detail.event = event;
        try { trace(detail); } catch (e) { /* tracing must never break anything */ }
    }

    // ------------------------------------------------------------- showing

    function currentItems() {
        if (!found) { return []; }
        return view === 'stay' ? found.stay : found.go;
    }

    function show() {
        var items = currentItems();
        var lines = [];
        var i;
        for (i = 0; i < items.length; i++) { lines.push(rules.line(items[i])); }
        showList(lines);
    }

    function summary() {
        var going = found.go.length;
        var kept = found.stay.length;
        if (!going && !kept) { return 'Nothing to let go'; }
        if (!going) { return 'Nothing to let go, ' + kept + ' kept'; }
        return going + ' to go' + (kept ? ', ' + kept + ' kept' : '');
    }

    function fail(what, e) {
        note('error', { what: what, message: String(e) });
        log('Letting Go: ' + what + ' failed: ' + e + '\n');
        showStatus('Error: see Max Console');
    }

    // ------------------------------------------------------------ removing

    function keyOf(entry) {
        return (entry.kind === 'group' ? 'track' : entry.kind) + ':' + entry.id;
    }

    // Each remover looks the thing up afresh by its id, deletes it at the
    // place it has now, and reports whether it is gone. Something that
    // already went with another deletion (a track with its group) counts
    // as gone.
    function removeDevice(entry) {
        var list = ids(entry.parentId, 'devices');
        var index;
        if (list === null) { return false; }
        index = list.indexOf(entry.id);
        if (index === -1) { return true; }
        aim(entry.parentId).call('delete_device', index);
        list = ids(entry.parentId, 'devices');
        return list !== null && list.indexOf(entry.id) === -1;
    }

    // A clip in the Session goes through its slot, and only while the slot
    // holds this very clip. One in the Arrangement is handed to its track.
    function removeClip(entry) {
        var list;
        if (entry.where === 'session') {
            if (flag(entry.slotId, 'has_clip') === false) { return true; }
            if (child(entry.slotId, 'clip') !== entry.id) { return false; }
            aim(entry.slotId).call('delete_clip');
            return flag(entry.slotId, 'has_clip') === false;
        }
        if (entry.where !== 'arrangement') { return false; }
        list = ids(entry.hostId, 'arrangement_clips');
        if (list === null) { return false; }
        if (list.indexOf(entry.id) === -1) { return true; }
        aim(entry.hostId).call('delete_clip', 'id', parseInt(entry.id, 10));
        list = ids(entry.hostId, 'arrangement_clips');
        return list !== null && list.indexOf(entry.id) === -1;
    }

    function removeFromSong(entry, property, method) {
        var list = idsVia(song, property);
        var index;
        if (list === null) { return false; }
        index = list.indexOf(entry.id);
        if (index === -1) { return true; }
        song.call(method, index);
        list = idsVia(song, property);
        return list !== null && list.indexOf(entry.id) === -1;
    }

    // A last look before a group goes. Deleting a group in Live deletes
    // whatever is inside it, and that is how a group has to go: Live will not
    // delete the only track left in one. So every track must say, in so many
    // words, which group it is in, and each one inside this group, however
    // deep, must be on the list (`listed`: track id -> true).
    function groupHoldsOnly(groupId, listed) {
        var list = idsVia(song, 'tracks');
        var i, group, guard;
        if (list === null) { return false; }
        for (i = 0; i < list.length; i++) {
            if (list[i] === groupId) { continue; }
            group = groupOf(list[i]);
            guard = 0;
            while (group !== null) {
                if (group === undefined || guard > list.length) { return false; }
                if (group === groupId) {
                    if (listed[list[i]] !== true) { return false; }
                    break;
                }
                group = groupOf(group);
                guard++;
            }
        }
        return true;
    }

    function removeOne(entry, listed) {
        try {
            if (entry.kind === 'device') { return removeDevice(entry); }
            if (entry.kind === 'clip') { return removeClip(entry); }
            if (entry.kind === 'group' && !groupHoldsOnly(entry.id, listed)) {
                log('Letting Go: left the group ' + entry.label + ' alone: something in it is not on the list\n');
                return false;
            }
            if (entry.kind === 'scene') { return removeFromSong(entry, 'scenes', 'delete_scene'); }
            if (entry.kind === 'return') { return removeFromSong(entry, 'return_tracks', 'delete_return_track'); }
            return removeFromSong(entry, 'tracks', 'delete_track');
        } catch (e) {
            log('Letting Go: could not remove ' + entry.label + ': ' + e + '\n');
            return false;
        }
    }

    // Clips and devices first, while every track still stands; then scenes,
    // groups, tracks and returns. Groups go from the top down, each taking
    // what it holds with it, so a track that went with its group counts as
    // gone when its turn comes. Everything else goes from the bottom up.
    function removeAll(list) {
        var done = { removed: 0, failed: 0, log: [] };
        var order = ['clip', 'device', 'scene', 'group', 'track', 'return'];
        var listed = {};
        var k, i, n, entry, gone;
        for (i = 0; i < list.length; i++) {
            if (list[i].kind === 'track' || list[i].kind === 'group') { listed[list[i].id] = true; }
        }
        for (k = 0; k < order.length; k++) {
            for (n = 0; n < list.length; n++) {
                i = (order[k] === 'group') ? n : list.length - 1 - n;
                entry = list[i];
                if (entry.kind !== order[k]) { continue; }
                gone = removeOne(entry, listed);
                if (gone) { done.removed++; } else { done.failed++; }
                done.log.push({ kind: entry.kind, id: entry.id, label: entry.label, gone: gone });
            }
        }
        return done;
    }

    // ----------------------------------------------------------- public API

    // Call once Live says the device is loaded (live.thisdevice): the Live
    // API cannot be used before that.
    function init() {
        if (ready) { dispose(); }
        song = new LiveAPI(noop, 'live_set');
        reader = new LiveAPI(noop, 'live_set');
        locator = new LiveAPI(noop, 'live_set');
        snapshot = null;
        found = null;
        ready = true;
        note('init', { settings: settings, view: view });
        showList([]);
        showStatus('Press Scan');
        if (trace) { scan(); }
    }

    function dispose() {
        song = null;
        reader = null;
        locator = null;
        snapshot = null;
        found = null;
        ready = false;
    }

    // Reads the set and fills the lists. Changes nothing in Live.
    function scan() {
        var started = now();
        if (!ready) { return; }
        try {
            snapshot = readSet();
            found = rules.sort(snapshot, settings);
            stats.scans++;
            stats.lastMs = now() - started;
            show();
            showStatus(summary());
            note('scan', {
                ms: stats.lastMs, go: found.go, stay: found.stay, snapshot: snapshot, routings: rawRoutings,
                probe: trace ? probe(snapshot) : null
            });
        } catch (e) {
            found = null;
            snapshot = null;
            showList([]);
            fail('scan', e);
        }
    }

    // Removes what the last scan listed under "To go", as long as each thing
    // still qualifies when the set is read again now.
    function letGo() {
        var wanted, fresh, still, todo, changed, done, parts, i;
        if (!ready) { return; }
        if (!found) {
            showStatus('Scan first');
            return;
        }
        wanted = found.go;
        if (!wanted.length) {
            showStatus('Nothing to let go');
            return;
        }
        try {
            fresh = rules.sort(readSet(), settings);
            still = {};
            for (i = 0; i < fresh.go.length; i++) { still[keyOf(fresh.go[i])] = fresh.go[i]; }
            todo = [];
            for (i = 0; i < wanted.length; i++) {
                if (Object.prototype.hasOwnProperty.call(still, keyOf(wanted[i]))) {
                    todo.push(still[keyOf(wanted[i])]);
                }
            }
            changed = wanted.length - todo.length;
            done = removeAll(todo);
            stats.lastRemoved = done.removed;
            stats.removed += done.removed;

            // Look again, so the lists show what is left.
            snapshot = readSet();
            found = rules.sort(snapshot, settings);
            show();
            parts = ['Removed ' + done.removed];
            if (changed) { parts.push(changed + ' had changed'); }
            if (done.failed) { parts.push(done.failed + ' would not go'); }
            showStatus(parts.join(', '));
            note('letgo', { wanted: wanted.length, changed: changed, removed: done.removed, failed: done.failed, items: done.log });
        } catch (e) {
            found = null;
            snapshot = null;
            showList([]);
            fail('let go', e);
        }
    }

    // A line of the list was clicked: show that thing in Live.
    function pickItem(index) {
        var items = currentItems();
        var entry = items[parseInt(index, 10)];
        if (!ready || !entry) { return; }
        try {
            locator.goto('live_set view');
            if (entry.kind === 'scene') {
                locator.set('selected_scene', 'id', parseInt(entry.id, 10));
            } else {
                locator.set('selected_track', 'id', parseInt(entry.hostId, 10));
                if (entry.kind === 'device') { locator.call('select_device', 'id', parseInt(entry.id, 10)); }
                if (entry.kind === 'clip') {
                    // The slot is highlighted in the Session, and the clip is
                    // what the Clip View shows when it is opened.
                    if (entry.where === 'session') {
                        locator.set('highlighted_clip_slot', 'id', parseInt(entry.slotId, 10));
                    }
                    locator.set('detail_clip', 'id', parseInt(entry.id, 10));
                }
            }
            note('pick', { kind: entry.kind, id: entry.id, label: entry.label });
        } catch (e) {
            log('Letting Go: could not show ' + entry.label + ': ' + e + '\n');
        }
    }

    // A control changed. Numbers are positions in the control's list of
    // choices. After a scan, the lists are sorted again from what was read;
    // "Let go" reads the set afresh in any case.
    function setting(name, value) {
        var n;
        switch (String(name)) {
        case 'devices': settings.devices = toNumber(value) !== 0; break;
        case 'tracks': settings.tracks = toNumber(value) !== 0; break;
        case 'returns': settings.returns = toNumber(value) !== 0; break;
        case 'scenes': settings.scenes = toNumber(value) !== 0; break;
        case 'clips': settings.clips = toNumber(value) !== 0; break;
        case 'lock':
            n = parseInt(first(value), 10);
            if (n >= 0 && n < LOCK_MARKERS.length) { settings.lockMarker = LOCK_MARKERS[n]; }
            break;
        case 'marker':   // any text at all, for a marker the Lock menu does not offer
            settings.lockMarker = (value === undefined || value === null) ? '' : String(value);
            break;
        case 'view': view = pick(VIEWS, first(value), view); break;
        default:
            log('Letting Go: unknown setting "' + name + '"\n');
            return;
        }
        if (!ready || !snapshot) { return; }
        try {
            if (String(name) !== 'view') {
                found = rules.sort(snapshot, settings);
                showStatus(summary());
            }
            show();
        } catch (e) {
            fail('sorting', e);
        }
    }

    function report() {
        var info = {
            ready: ready,
            settings: settings,
            view: view,
            scanned: !!found,
            toGo: found ? rules.count(found.go) : null,
            kept: found ? rules.count(found.stay) : null,
            scans: stats.scans,
            lastMs: stats.lastMs,
            lastRemoved: stats.lastRemoved,
            removed: stats.removed
        };
        log('Letting Go: ' + JSON.stringify(info) + '\n');
        return info;
    }

    return {
        init: init,
        dispose: dispose,
        setting: setting,
        scan: scan,
        letGo: letGo,
        pick: pickItem,
        report: report,
        found: function () { return found; }
    };
}

// ---------------------------------------------------------------------------
// The [v8] object. Messages it understands:
//
//   bang                    from live.thisdevice: the device is loaded
//   setting <name> <value>  a control changed (see `setting` above)
//   scan                    the Scan button
//   letgo                   the Let go button
//   pick <index>            a line of the list was clicked
//   report                  print what it knows to the Max Console
//
// The left outlet sends a short status line ("3 to go, 1 kept"), one word per
// list item so a comment box shows it without quotes. The right outlet fills
// the list: `clear`, then one `append <words>` per line.
// ---------------------------------------------------------------------------

var lgDevice = null;
var lgHost = this;

// The controls in the patch, by the last part of their scripting name
// ("lg_devices", "lg_lock", ...). Each one sends `setting <name> <value>` when
// it changes. At load their values are also read straight from the controls,
// so the script starts from what the device shows.
var LG_CONTROLS = ['devices', 'tracks', 'returns', 'scenes', 'clips', 'lock', 'view'];

function lgReadControls() {
    var i, box, value, home;
    for (i = 0; i < LG_CONTROLS.length; i++) {
        try {
            home = (lgHost && lgHost.patcher) ? lgHost.patcher : patcher;
            box = home.getnamed('lg_' + LG_CONTROLS[i]);
            if (!box) { continue; }
            value = box.getvalueof();
            if (value !== null && typeof value === 'object') { value = value[0]; }
            if (value !== undefined && value !== null) { lgDevice.setting(LG_CONTROLS[i], value); }
        } catch (e) {
            // No matter: the control reports its own value as well.
        }
    }
}

function lgShowList(lines) {
    var i;
    outlet(1, 'clear');
    for (i = 0; i < lines.length; i++) {
        outlet(1, ['append'].concat(String(lines[i]).split(' ').filter(function (word) { return word !== ''; })));
    }
}

if (typeof LiveAPI !== 'undefined' && typeof outlet === 'function') {
    inlets = 1;
    outlets = 2;
    autowatch = 1;
    lgDevice = createLettingGo({
        LiveAPI: LiveAPI,
        post: post,
        status: function (text) { outlet(0, String(text).split(' ')); },
        show: lgShowList,
        // LG_TRACE only exists in the trace build (`node build.js --trace`).
        trace: (typeof LG_TRACE === 'function') ? LG_TRACE : null
    });
}

function bang() {
    if (lgDevice) {
        lgReadControls();
        lgDevice.init();
        // LG_READY only exists in the trace build, like LG_TRACE.
        if (typeof LG_READY === 'function') { LG_READY(); }
    }
}

function setting(name) {
    var rest = Array.prototype.slice.call(arguments, 1);
    if (lgDevice) { lgDevice.setting(name, rest.length > 1 ? rest.join(' ') : rest[0]); }
}

function scan() {
    if (lgDevice) { lgDevice.scan(); }
}

function letgo() {
    if (lgDevice) { lgDevice.letGo(); }
}

function pick(index) {
    if (lgDevice) { lgDevice.pick(index); }
}

function report() {
    if (lgDevice) { lgDevice.report(); }
}

function notifydeleted() {
    if (lgDevice) { lgDevice.dispose(); }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createLettingGo: createLettingGo };
}
