import { readCapture } from '../capture';
import { cardFacts, createReviewCard, listCardVersions, MAX_REVIEW_CARD_BYTES, readReviewCard, type ReviewCard } from '../review-card';

import { reviewWalkthrough } from '../review-walkthrough';

const dialog = () => document.querySelector<HTMLDialogElement>('#review-card-dialog')!;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, label = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = label;
  return el;
}

function addField(host: HTMLElement, label: string, field: HTMLElement) {
  const holder = make('label', label);
  holder.append(field);
  host.append(holder);
}

async function boundedUtf8(blob: Blob): Promise<string> {
  if (blob.size > MAX_REVIEW_CARD_BYTES) throw new Error('Input exceeds 8 MiB.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await blob.arrayBuffer());
}

function originalObservation(card: ReviewCard, which: 'before' | 'after', mount: HTMLElement) {
  const run = card.finding.receipt;
  if (which === 'after') {
    mount.append(make('p', 'No comparison run receipt is attached to this card.'));
    return;
  }
  if (run.state !== 'recorded') {
    mount.append(make('p', run.state === 'absent' ? 'No original run receipt was attached.' :
      'The embedded receipt cannot be displayed or matched to the original anchor. The card still preserves its original bytes.'));
    return;
  }
  mount.append(make('p', `Run ${run.runId} · ${run.capturedAt}`),
    make('p', 'Self-reported workbench simulation. Not target execution; this card did not verify how the simulation ran.'));
  if (run.selectedCandidate) mount.append(make('p', `Selected candidate: ${run.selectedCandidate}`));
  const format = (cells: readonly (readonly [number, number])[], omitted: number) =>
    (cells.length ? cells.map(([x, y]) => `[${x}, ${y}]`).join(', ') : 'none') +
    (omitted ? ` · ${omitted} more in original receipt` : '');
  const list = make('ul');
  for (const row of run.rows) {
    const outcome = row.result === 'placed' ? 'Placed' : row.result === 'no-edge-contact' ? 'Rejected: no shared edge' :
      `Rejected: overlap at ${format(row.overlaps, row.omittedCells)}`;
    list.append(make('li', `Candidate ${row.candidateId}: ${outcome} · attempted cells: ${format(row.attempted, row.omittedAttempted)}`));
  }
  if (list.childElementCount) mount.append(list);
  else mount.append(make('p', 'No observations recorded in the receipt.'));
  if (run.omittedRows) mount.append(make('p', `${run.omittedRows} more observation(s) in the embedded original receipt.`));
  mount.append(make('p', `Recorded occupied cells: ${format(run.occupied, run.omittedOccupied)}`));
}

function sideColumn(card: ReviewCard, which: 'before' | 'after') {
  const side = card[which];
  const panel = make('section');
  panel.className = 'review-card-side';
  const heading = make('h3', which === 'before' ? 'Before · original' : 'After · comparison');
  panel.append(heading, make('p', `${side.node?.label || side.anchor.objectId} · ${side.anchor.snapshotId}`),
    make('code', `${side.anchor.objectId} · ${which === 'before' ? card.beforeDigest : card.afterDigest}`));
  if (!side.node) {
    panel.append(make('p', 'Comparison object missing. No other object was substituted.'));
    return panel;
  }
  function cell(label: string) {
    const box = make('section');
    box.className = 'review-card-cell';
    box.append(make('h4', label));
    panel.append(box);
    return box;
  }
  const facts = cardFacts(side);
  if (which === 'before') originalObservation(card, which, cell('Workbench observation'));
  const frame = cell('Frame');
  const capture = readCapture(side.version.capture, side.version.nodes);
  const box = capture?.hotspots.find(h => h.nodeId === side.anchor.objectId);
  if (capture && box) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Recorded ${which} region of ${side.anchor.objectId}`);
    const img = document.createElementNS(ns, 'image');
    img.setAttribute('href', capture.imageSrc);
    img.setAttribute('width', String(capture.width));
    img.setAttribute('height', String(capture.height));
    svg.append(img);
    frame.append(svg);
  } else {
    frame.append(make('p', 'No recorded frame for this object.'));
  }
  cell('Trigger').append(make('p', facts.trigger ?? 'No trigger recorded.'));
  const code = cell('Code anchors');
  code.append(make('p', facts.code.length ? 'Recorded locators. Source presence and execution were not checked here.' : 'No code anchor recorded.'));
  for (const anchor of facts.code) code.append(make('code', anchor));
  if (which === 'after') originalObservation(card, which, cell('Workbench observation'));
  const receipts = cell('Declared test evidence');
  if (!facts.checks.length) receipts.append(make('p', 'No associated test check recorded in this snapshot.'));
  for (const { check, label } of facts.checks) {
    receipts.append(make('strong', label), make('p', `Revision: ${check.revision} · Method: ${check.method}`),
      make('p', `Expected: ${check.expected}`), make('p', check.observed.trim()
        ? `Recorded observation: ${check.observed}` : 'No observation supplied.'));
  }
  return panel;
}

function walkthrough(card: ReviewCard) {
  const facts = reviewWalkthrough(card);
  const panel = make('section');
  panel.className = 'review-walkthrough';
  panel.setAttribute('aria-label', 'Evidence walkthrough');
  const controls = make('div');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Walkthrough steps');
  const detail = make('div');
  detail.setAttribute('aria-live', 'polite');
  const names = ['Original report', 'Comparison logic', 'Retest status'];
  const controlsList = names.map((name, index) => {
    const control = make('button', `${index + 1}. ${name}`);
    control.type = 'button';
    control.onclick = () => showStep(index);
    controls.append(control);
    return control;
  });
  function showStep(index: number) {
    controlsList.forEach((control, i) => control.setAttribute('aria-pressed', String(i === index)));
    detail.replaceChildren(make('h4', names[index]));
    if (index === 0) {
      detail.append(make('p', `${card.before.node?.label || card.before.anchor.objectId} · ${card.before.anchor.snapshotId}`),
        make('p', `Reported observation: ${card.finding.actual}`),
        make('p', 'This is the original report, not an independently repeated observation.'));
    } else if (index === 1) {
      if (!card.after.node) {
        detail.append(make('p', 'Comparison object missing. No alternative is shown.'));
        return;
      }
      detail.append(make('p', `${card.after.node.label || card.after.anchor.objectId} · ${card.after.anchor.snapshotId}`),
        make('p', 'Direct links from this object only. Static links and locators do not prove execution or a code change.'));
      if (!facts.anchors.length && !facts.relations.length) detail.append(make('p', 'No local logic links or source locators recorded.'));
      for (const anchor of facts.anchors) detail.append(make('code', anchor));
      const list = make('ul');
      for (const row of facts.relations) {
        const item = make('li', `${row.label} · ${row.type} · ${row.state}`);
        for (const anchor of row.anchors) item.append(make('code', anchor));
        list.append(item);
      }
      if (list.childElementCount) detail.append(list);
      if (facts.omitted) detail.append(make('p', `${facts.omitted} more direct links in the comparison bundle.`));
    } else {
      const text = facts.retest === 'missing-counterpart'
        ? 'Not verified. The comparison object is missing.'
        : facts.retest === 'declared-only'
          ? 'Not verified. The comparison bundle declares a test observation, but this card does not verify execution.'
          : 'Awaiting retest. No comparison test observation is recorded for this object.';
      detail.append(make('p', text), make('p', 'An original frame, static link or successful agent command is not a comparison retest.'));
    }
  }
  panel.append(make('h3', 'Evidence walkthrough'), controls, detail);
  showStep(0);
  return panel;
}

export function openReviewCards(saved?: { id: string; finding: string }) {
  const mount = dialog();
  const close = make('form');
  close.method = 'dialog';
  close.append(make('button', 'Close'));
  const title = make('h2', 'Review cards');
  title.id = 'review-card-title';
  const explanation = make('p', 'Build a local before/after handoff, or open one without the original workspace. The complete finding and both bundles must fit inside one 8 MiB card.');
  const status = make('p');
  status.setAttribute('role', 'status');
  const body = make('div');
  const output = make('div');
  mount.replaceChildren(title, explanation, status, body, output, close);
  mount.showModal();
  const open = make('input');
  open.type = 'file';
  open.accept = '.json,application/json';
  addField(body, 'Open a review card', open);

  const build = make('details');
  build.open = !!saved;
  build.append(make('summary', 'Build a review card'));
  body.append(build);
  const file = () => {
    const control = make('input');
    control.type = 'file';
    control.accept = '.json,application/json';
    return control;
  };
  const before = file(), after = file(), finding = file();
  if (!saved) {
    addField(build, 'Original exported finding', finding);
    addField(build, 'Original bundle', before);
  } else {
    build.append(make('p', `Original finding: ${saved.id}`));
  }
  addField(build, 'Comparison bundle', after);
  const snapshot = make('select');
  const objectId = make('input');
  objectId.maxLength = 128;
  objectId.autocomplete = 'off';
  addField(build, 'Comparison snapshot', snapshot);
  const choices = make('datalist');
  choices.id = 'review-card-object-options';
  objectId.setAttribute('list', choices.id);
  addField(build, 'Comparison object ID', objectId);
  build.append(choices);
  objectId.placeholder = 'Exact ID; do not match by label';
  const submit = make('button', 'Compare selected revisions');
  build.append(submit);
  let generation = 0;
  let afterInput: string | undefined;
  let versions: ReturnType<typeof listCardVersions> = [];

  function invalidate() {
    output.replaceChildren();
    status.textContent = '';
    return ++generation;
  }
  const current = (n: number) => mount.open && status.isConnected && n === generation;
  const error = (n: number, e: unknown) => {
    if (current(n)) status.textContent = e instanceof Error ? e.message : 'Review card unavailable.';
  };
  function show(n: number, card: ReviewCard) {
    if (!current(n)) return;
    const columns = make('div');
    columns.className = 'review-card-columns';
    columns.append(sideColumn(card, 'before'), sideColumn(card, 'after'));
    const save = make('button', 'Download review card');
    save.onclick = () => {
      const url = URL.createObjectURL(new Blob([card.raw], { type: 'application/json' }));
      const a = make('a');
      a.href = url;
      a.download = `review-${card.findingId.slice(0, 12)}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    output.replaceChildren(make('h3', card.finding.title), make('p', `Original report: ${card.finding.actual}`),
      make('p', 'The file digests, original anchor and comparison selection match the card. Recorded locators, test statements and your comparison selection are not verification of execution or a fix.'),
      walkthrough(card), columns, make('p', 'The download includes the complete original finding and both bundles. Share only with intended reviewers.'), save);
    status.textContent = 'Review card opened.';
  }

  before.onchange = finding.onchange = objectId.oninput = invalidate;
  snapshot.onchange = () => {
    objectId.value = '';
    invalidate();
    const objects = versions.find(version => version.id === snapshot.value)?.objects ?? [];
    choices.replaceChildren(...objects.map(object => new Option(object.label, object.id)));
  };
  after.onchange = async () => {
    const n = invalidate();
    snapshot.replaceChildren(new Option('Choose a snapshot', ''));
    afterInput = undefined;
    versions = [];
    objectId.value = '';
    choices.replaceChildren();
    const selected = after.files?.[0];
    if (!selected) return;
    try {
      const raw = await boundedUtf8(selected);
      const parsedVersions = listCardVersions(raw);
      if (!status.isConnected || after.files?.[0] !== selected) return;
      afterInput = raw;
      versions = parsedVersions;
      for (const version of versions) snapshot.add(new Option(`${version.label} · ${version.id}`, version.id));
    } catch (e) { error(n, e); }
  };
  open.onchange = async () => {
    const n = invalidate();
    const file = open.files?.[0];
    open.value = '';
    if (!file) return;
    status.textContent = 'Reading card…';
    try { show(n, await readReviewCard(await boundedUtf8(file))); }
    catch (e) { error(n, e); }
  };
  submit.onclick = async () => {
    const n = invalidate();
    const beforeFile = before.files?.[0], findingFile = finding.files?.[0], afterJson = afterInput;
    const anchor = { snapshotId: snapshot.value, objectId: objectId.value.trim() };
    if ((!saved && (!beforeFile || !findingFile)) || !afterJson || !anchor.snapshotId || !anchor.objectId) {
      status.textContent = 'Choose the files, comparison snapshot, and exact object ID.';
      return;
    }
    status.textContent = 'Reading revisions…';
    try {
      const beforeJson = saved ? await archivedBundle(saved.id) : await boundedUtf8(beforeFile!);
      const findingJson = saved?.finding ?? await boundedUtf8(findingFile!);
      const card = await createReviewCard(findingJson, beforeJson, afterJson, anchor);
      if (saved && card.findingId !== saved.id) throw new Error('Stored finding bytes no longer match the selected finding ID.');
      show(n, card);
    } catch (e) { error(n, e); }
  };
}

async function archivedBundle(id: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid finding ID.');
  const res = await fetch(`/api/findings/${id}/bundle`);
  if (!res.ok) throw new Error('The exact original bundle could not be read.');
  const reader = res.body?.getReader();
  if (!reader) throw new Error('The exact original bundle could not be read.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let raw = '', size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return raw + text.decode();
      size += value.byteLength;
      if (size > MAX_REVIEW_CARD_BYTES) throw new Error('Original bundle exceeds 8 MiB.');
      raw += text.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => undefined); }
}
