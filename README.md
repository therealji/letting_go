# Letting Go

A Max for Live device that finds the dead weight in a Live set and removes it
when you say so: devices that are switched off, tracks with nothing on them,
return tracks nothing sends to, empty scenes at the bottom of the Session
View, and muted clips.

It never removes anything by itself. **Scan** lists what it found and changes
nothing. **Let go** removes what is on that list, and one undo brings it back.

> **Checked in Live 12.4.17 on macOS**, on copies of one of Live's demo songs
> grown to 116 tracks, and tested against a simulated Live (219 tests). What
> was tried and what was not is under [Checked in Live](#checked-in-live). Try
> it on a copy of a set first.

## Requirements

- Ableton Live 12 with Max for Live. Written against Live 12.4.17 Suite, which
  bundles Max 9.1.5.
- The device uses Max's `[v8]` object, which needs Max 9 (Live 12.1 or later).
- Node, only if you want to run the tests or rebuild the device. They use
  Node's built-in test runner and were run with Node 23.

## Install

The device is one file: [device/LettingGo.amxd](device/LettingGo.amxd). The
script is embedded in it.

1. Copy `device/LettingGo.amxd` to somewhere permanent, for example the Max
   Audio Effect folder of your User Library:
   - macOS: `~/Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/`
   - Windows: `%USERPROFILE%\Documents\Ableton\User Library\Presets\Audio Effects\Max Audio Effect\`

   These are Live's default locations; if you moved your User Library, Live's
   Library settings show where it is.
2. In Live, drag it from the browser onto any track. The master track is a
   good home.
3. You can delete the device again when you are done; it keeps nothing in the
   set.

It is an audio effect that passes audio through unchanged.

## Use

1. Press **Scan**. The list fills with what can go, one line each, with the
   reason: `Bass > Utility: switched off`. A device inside a rack is shown by
   its track and its own name, `Bass > ... > Utility`, so that the reason fits.
2. Click a line to see that track, device or scene in Live. A clip opens in
   the Clip View.
3. Switch the tab above the list to **Kept** to see what would have gone but
   is protected, and why: `Vox > Auto Filter: its on/off is automated`.
4. Press **Let go**. Everything on the To go list is removed.
5. Changed your mind? Press Cmd+Z (Ctrl+Z on Windows) in Live.

Let go reads the set again before it removes anything. Whatever changed since
the scan is left alone: a device you switched back on, a track you dropped a
clip into, a switch you drew automation for. The status line says how many
(`Removed 7, 1 had changed`). Things that only became dead weight after the
scan are not removed either, because you never saw them on the list.

One Let go is one undo step. Live joins changes that devices make one after
another into a single step until you edit something yourself, so two Let go
passes in a row, with nothing done in between, come back with one undo.
Pressing Scan or Let go, or looking at the other list, adds no undo step of
its own. Changing a switch or the Lock menu does, like any device control.

### Controls

| Control | What it does |
| --- | --- |
| Devices, Tracks, Returns, Scenes, Muted clips | What to look for. All five start on. Switching one off takes its kind off the lists at once. |
| Lock | The lock marker: a name ending in `*` (or `!`, `~`, `+`) protects that track, return, device or clip. `No lock` switches this off. |
| To go / Kept | Which list is showing. |
| Scan | Look through the set. Changes nothing. |
| Let go | Remove what is on the To go list. |

### What counts as dead weight

| Kind | Goes when | Stays when |
| --- | --- | --- |
| Device | it is switched off | its on/off switch is automated; a macro or a device drives the switch; a clip on its track has automation; its track is frozen |
| Track | it has no clips, in Session, Arrangement or take lanes, and no devices | it is armed; it monitors its input (`In`); another track is routed to or from it |
| Group | everything inside it goes, and it holds no device | anything inside it stays; it holds a device |
| Return | every send to it, from tracks and from other returns, is all the way down | a send to it is automated; any clip in the set has automation; a track is routed to it |
| Scene | it is empty, unnamed, and below the last scene that holds a clip | it has a name, a tempo or a time signature |
| Clip | it is muted (its activator is off), in the Session or the Arrangement | its track is frozen; it is in a take lane |

Also:

- **Locked names stay.** A locked track protects the devices and the clips
  on it, and a locked group protects the tracks inside it.
- **Muted clips are listed last**, one line each, with the scene or the bar
  they are in: `Bass > Take 2 (bar 17): muted`. Bars are counted with the
  song's time signature, as if it never changed.
- **A clip that goes can leave its track or scene empty.** Those do not go in
  the same pass. They are on the list Let go shows afterwards, and a second
  Let go removes them.
- **Only the clip leaves the set.** An audio clip's file stays on disk.
- **Muted notes inside a MIDI clip and muted tracks are not looked at.**
- **A switched-off rack goes as one thing.** A rack that is on is looked
  into, chain by chain.
- **Empty scenes between clips are not touched.** They are often stop rows or
  spacers. Only the run of empty scenes at the bottom goes.
- **Live keeps one track and one scene.** If every track or every scene would
  go, the first one stays.
- **Live keeps one track in a group.** Live will not delete the only track
  left in a group. So a group goes as a whole, and when a group stays, for
  example because it holds a device, the first of its empty tracks stays with
  it (`Live needs a track in its group`).
- **Letting Go never removes itself**, the rack it is in, or the return it
  sits on.

### Automation on a device's on/off switch

A device that is switched off right now may be switched on later by
automation. Letting Go does not remove such a device. It checks three things
for every switched-off device:

1. **Automation of the switch itself.** Live reports this for each parameter.
   A device whose on/off has automation in the Arrangement stays. Live has a
   second state for automation that is overridden at the moment; that keeps
   the device too.
2. **Automation inside clips.** Live lets a device ask a clip whether it has
   any automation, but not which control that automation moves. So when any
   clip on a track has automation, in Session, Arrangement or a take lane,
   every switched-off device on that track stays. This keeps more than strictly needed; the Kept list says so
   (`a clip on its track has automation`), and you can remove such a device
   by hand once you have looked.
3. **A switch that something else drives.** When a rack macro is mapped to
   the on/off switch, or a Max for Live device has taken the switch over (Live
   greys it out), the device stays.

The same care applies to sends: a return stays when a send to it is automated,
or when any clip has automation that might be moving a send.

### When Live does not answer

Nothing goes unless every check says it is safe. If Live gives no answer, or
an answer the device does not understand, the thing stays and the Kept list
says what could not be read (`could not read its automation`). A group is
only removed when every track in the set has said which group it is in, and
every track inside the group is on the list, because deleting a group in Live
deletes the tracks inside it.

## Limitations

- **MIDI and key mappings are invisible.** Live does not tell a device that a
  switch is mapped to a key or a MIDI controller. A switched-off device you
  toggle from a controller looks like dead weight. Lock it (add `*` to its
  name) or switch Devices off.
- **A Max for Live device that sets a switch without taking it over** cannot
  be told from a switch nobody touches. Only switches Live shows greyed out,
  and macro mappings, are recognised.
- **Clip automation is all or nothing**, as described above.
- **Routing is matched by name.** Two tracks with the same name can make the
  device keep an empty track that it could have removed. It never causes a
  removal.
- **A large set takes a moment to scan.** Every clip slot and device is read,
  and Live's window does not respond until the scan is done. Measured in Live:
  about 0.5 seconds for 60 tracks with 550 devices, and about 1.1 seconds for
  116 tracks with 1,080 devices. The first scan after a big change to the set
  took longer, up to 6 seconds. Let go reads the set again before and after it
  removes, so it takes longer than a scan: about 6 seconds on the 116-track
  set to remove two empty tracks. Every clip is asked whether it is muted:
  300 clips on one track added 0.1 seconds to a scan, and Let go removed the
  150 muted ones in about a second.
- **The last line showing in the list can be cut in half.** The list scrolls.
- **Two Let go passes in a row are one undo**, as described under Use.

### Checked in Live

Done in Live 12.4.17 on macOS with the trace build described below, on a blank
set and on copies of one of Live's demo songs that had automation added to
on/off switches. Live's audio engine was off throughout.

What Live confirmed:

- **It loads and draws.** The generated `.amxd` loads, the lists fill, and
  the reasons in the Kept list can be read in full.
- **The mouse works on everything.** Scan, Let go, the tab and a line in the
  list were clicked; the line showed its track in Live. Scan and the tab made
  no undo step. After a clicked Let go, one Cmd+Z brought both tracks back.
  The build in `device/` was loaded and clicked as well.
- **Live answers as expected.** Every property the scan reads came back in
  the form the script expects.
- **An automated on/off keeps the device.** A switched-off device with
  Arrangement automation on its on/off was kept (`its on/off is automated`),
  on a track with no clip automation, while a plain switched-off device next
  to it was removed. After Let go the automated device was still there.
- **Overridden automation keeps the device.** A rack whose on/off is automated
  was switched off by hand, which lights Live's Re-Enable Automation button.
  Live reports that as its second automation state; the rack was kept
  (`its on/off is automated`) and was still there after Let go.
- **A frozen track keeps its devices.** A switched-off device on a frozen
  track moved from To go to Kept (`its track is frozen`), and a track frozen
  between Scan and Let go was left alone (`1 had changed`).
- **A device Live calls active is switched on.** The scan relies on this to
  skip the switch of every device that is running. For all 553 devices of the
  test set the two agreed; a device Live does not call active is always
  judged by its own switch.
- **An on/off driven from elsewhere keeps the device.** The demo song has
  ten switched-off devices whose switch Live reports as taken over, by rack
  macros; all were kept.
- **Clip automation is seen**, and it kept the returns and the switched-off
  devices on those tracks.
- **Let go removes what it lists**: switched-off devices, also inside a rack;
  empty tracks; a group with the tracks inside it; a return nothing sends to;
  empty scenes at the bottom. Nothing failed and Live's log showed no errors.
- **One undo brings a whole pass back**, and leaves the step before it alone.
- **A large set.** The demo song was grown to 60 and then 116 tracks by
  duplicating tracks; the times are under Limitations. The lists matched what
  the smaller set gave, and Let go and undo worked there.
- **Muted clips.** In a blank set, muted MIDI clips in clip slots and in the
  Arrangement were listed and removed, the clips that were not muted stayed,
  and a clip named `Keep*` was kept. One undo brought them all back, with
  their names and still muted: three clips in one test, 153 in another. The
  Muted clips switch was clicked with the mouse, and a click on a clip's line
  opened it in the Clip View.
- **Groups.** Live refused to delete the only track left in a group, which
  is why a group now goes as a whole and a group that stays keeps one track.
  Both were tried again in Live after the change.

Not checked:

- **Muted audio clips, and muted clips on a frozen track or in a take lane.**
  The clips tried in Live were MIDI clips on ordinary tracks; the other cases
  ran against the simulated Live only.
- **A Max for Live device taking over a switch.** Only rack macros were tried.
- **With the audio engine on, or while the song plays.**
- **A real project.** The large set was one demo song with its tracks
  duplicated, so it had many racks but few kinds of device.
- **Windows.**

## Development

```
rules.js          what goes and what stays, and why. Pure, no Live API
letting_go.js     reads the set from Live, shows the lists, removes
patch.js          the device, as a description that becomes Max's patcher JSON
build.js          writes device/LettingGo.js, .maxpat and .amxd
trace_send.js     sends commands to the trace build (see below)
test/             Node tests: the rules, the Live layer against a fake Live,
                  and the built patch run in a small stand-in for Max
```

```bash
npm test
```

runs the build and all tests. `npm run build` only rebuilds `device/`.

### Seeing what it does inside Live

```bash
node build.js --trace
```

writes `trace/LettingGo.amxd` and leaves `device/` alone. That device scans
once as soon as it is dropped on a track, which changes nothing, and appends
one line of JSON to `trace/scan.jsonl` for every scan, every click in the list
and every Let go: what Live reported for each track, device, send and scene,
what was listed, and what was removed. The `trace/` folder is ignored by git,
because the device in it holds the path of this folder on your machine.

In the patch, the `report` message box prints the script's settings and
counts to the Max Console.

The trace build can also be driven from the shell, which is how the checks
above were made without the mouse:

```bash
node trace_send.js '["scan"]' '["get","live_set tracks 0","name"]'
```

appends commands to `trace/commands.txt`. The device runs the new ones when
Draw Mode is switched in Live's Options menu (the B key), and writes each
answer to `trace/scan.jsonl`. Besides `scan` and `letgo` there are `get`,
`count`, `info`, `set` and `call` for any Live API path, and `ui` to send a
message to one of the device's own controls; `build.js` lists them. Switch
Draw Mode back when you are done.
