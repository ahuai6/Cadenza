// The cover over the window while it moves between the two interfaces (actions/shell.ts): the page's ground, fading in
// over the one being left and out over the one arriving. It takes the pointer while it is up, so nothing half-gone or
// half-built is clicked.
import { shell } from '../actions/shell';
import { useStore } from '../state';
import s from './ShellCover.module.css';

export function ShellCover() {
  const cover = useStore(shell, (x) => x.cover);
  return <div className={s.cover} data-cover={cover} data-test="shell-cover" aria-hidden="true" />;
}
