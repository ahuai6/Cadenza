// The command registry: what applies to a target, in which order, and that the interface's abilities decide.
import { describe, expect, it } from 'vitest';
import {
  applies,
  commandForKey,
  commandsFor,
  define,
  iconOf,
  label,
  menuFor,
  run,
  setHost,
} from '../../src/app/commands/registry';

const ran: string[] = [];
define({
  id: 't.play',
  on: 'tracks',
  section: 'play',
  icon: 'play',
  label: () => 'Play',
  run: (t) => ran.push('play ' + t.ids.length),
});
define({
  id: 't.drop',
  on: 'tracks',
  section: 'remove',
  icon: 'trash',
  danger: true,
  label: () => 'Drop',
  run: () => ran.push('drop'),
});
define({
  id: 't.name',
  on: 'tracks',
  section: 'collect',
  icon: 'tag',
  label: (t) => `Name ${t.ids.length}`,
  when: (_t, h) => !!h.ask,
  sub: () => [{ label: 'one' }],
});
define({
  id: 'p.only',
  on: 'playlist',
  section: 'play',
  icon: 'play',
  label: () => 'P',
  when: (t) => t.ids.length > 0,
});
let on = false;
define({
  id: 'pl.toggle',
  on: 'player',
  section: 'play',
  icon: () => (on ? 'pause' : 'play'),
  label: () => (on ? 'Pause' : 'Play'),
  keys: ['Space'],
  run: () => (on = !on),
});
const some = { kind: 'tracks' as const, ids: ['a', 'b'] };

describe('commands', () => {
  it('a target gets its own commands, by section, a line between sections', () => {
    setHost({ ask: async () => 'x' });
    expect(commandsFor(some).map((c) => c.id)).toEqual(['t.play', 't.name', 't.drop']);
    const menu = menuFor(some);
    expect(menu.map((m) => (m === '-' ? '-' : m.label))).toEqual(['Play', '-', 'Name 2', '-', 'Drop']);
    expect(menu[2] !== '-' && menu[2].sub?.length).toBe(1);
    expect(menu[4] !== '-' && menu[4].danger).toBe(true);
    expect(commandsFor({ kind: 'playlist', id: 'p', name: 'P', ids: [] })).toEqual([]);
  });
  it('what the interface cannot do does not apply there', () => {
    setHost({});
    expect(applies('t.name', some)).toBe(false);
    expect(menuFor(some).map((m) => (m === '-' ? '-' : m.label))).toEqual(['Play', '-', 'Drop']);
  });
  it('runs by id; nothing happens where it does not apply', () => {
    run('t.play', some);
    run('p.only', { kind: 'playlist', id: 'p', name: 'P', ids: [] });
    run('t.drop', some);
    expect(ran).toEqual(['play 2', 'drop']);
    expect(label('t.name', some)).toBe('Name 2');
  });
  it('a command with choices only where there is more than one runs itself otherwise (4.0.0: a song of one artist)', () => {
    const went: string[] = [];
    define({
      id: 'p.go',
      on: 'playlist',
      section: 'go',
      icon: 'user',
      label: () => 'Go',
      run: (t) => went.push(t.name),
      sub: (t) => (t.ids.length > 1 ? t.ids.map((id) => ({ label: id, run: () => went.push(id) })) : null),
    });
    const one = menuFor({ kind: 'playlist', id: 'p', name: 'One', ids: ['a'] }).find(
      (m) => m !== '-' && m.label === 'Go',
    );
    expect(one !== '-' && !one?.sub && one?.run).toBeTruthy();
    if (one && one !== '-') one.run?.();
    const two = menuFor({ kind: 'playlist', id: 'p', name: 'Two', ids: ['a', 'b'] }).find(
      (m) => m !== '-' && m.label === 'Go',
    );
    expect(two !== '-' && two?.sub?.length).toBe(2);
    expect(went).toEqual(['One']);
  });
  it('an id is defined once', () => {
    expect(() => define({ id: 't.play', on: 'tracks', section: 'play', icon: 'x', label: () => '' })).toThrow(/twice/);
  });
  it('the player is a target too: an icon that follows what it would do, and the keys that take it', () => {
    const P = { kind: 'player' } as const;
    expect([iconOf('pl.toggle', P), label('pl.toggle', P)]).toEqual(['play', 'Play']);
    expect(commandForKey('Space', P)).toBe('pl.toggle');
    expect(commandForKey('KeyQ', P)).toBe(null);
    // (a key is the command's only on its own target)
    expect(commandForKey('Space', some)).toBe(null);
    run(commandForKey('Space', P)!, P);
    expect([iconOf('pl.toggle', P), label('pl.toggle', P)]).toEqual(['pause', 'Pause']);
  });
});
