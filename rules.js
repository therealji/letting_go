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
