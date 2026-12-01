import { anchorHint } from './graph';
import { state } from './state';

const tip = () => document.querySelector<HTMLElement>('#anchor-tip');

function place(x: number, y: number) {
  const el = tip();
  if (!el) return;
  const margin = 12;
  const left = Math.min(x + 14, window.innerWidth - el.offsetWidth - margin);
  const top = Math.min(y + 16, window.innerHeight - el.offsetHeight - margin);
  el.style.left = `${Math.max(margin, left)}px`;
  el.style.top = `${Math.max(margin, top)}px`;
}

export function hideRecordedAnchor() {
  const el = tip();
  if (!el) return;
  el.hidden = true;
}

export function showRecordedAnchor(objectId: string, x: number, y: number) {
  const el = tip();
  const node = state.version?.nodes.find(item => item.id === objectId);
  if (!el || !node) {
    hideRecordedAnchor();
    return;
  }
  el.textContent = anchorHint(node);
  el.hidden = false;
  place(x, y);
}
