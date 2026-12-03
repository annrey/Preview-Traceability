import { state } from '../state';

export type SelectionSource = HTMLElement | SVGElement;
type SelectObject = (id: string, openDetails: boolean, source?: SelectionSource) => void;
let selectObject: SelectObject;
type CompareObject = (snapshotId: string, source: HTMLSelectElement) => void;
let compareObject: CompareObject;
export function bindObjectComparison(compare: CompareObject) { compareObject = compare; }
export function chooseComparison(snapshotId: string, source: HTMLSelectElement) { compareObject(snapshotId, source); }
export function bindObjectSelection(select: SelectObject) { selectObject = select; }
export function choose(id: string, openDetails = false, source?: SelectionSource) {
  selectObject(id, openDetails, source);
}

export function reflectSelection(el: SelectionSource) {
  const actionOnly = el.dataset.canvasAction !== undefined && state.canvasTool === 'use';
  const active = !actionOnly && el.dataset.node === state.selected;
  el.classList.toggle('selected', active);
  if (actionOnly) el.removeAttribute('aria-pressed');
  else el.setAttribute('aria-pressed', String(active));
}
