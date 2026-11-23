// Synthetic target implementation. The workbench does not load or execute it.
export function reviewDraft(order) {
  if (order.status !== 'draft') return { tab: 'queue', changed: false };
  return { tab: 'queue', changed: true, order: { ...order, status: 'queued' } };
}

export function reviewReady(order) {
  if (order.status !== 'ready') return { tab: 'details', changed: false };
  return { tab: 'details', changed: false, order };
}
