// A deliberately isolated behavioral regression, not production game code.
export const revisions = {
  A: powered => powered ? 'open' : 'open',
  B: powered => powered ? 'open' : 'closed',
};
export function route(gate) { return gate === 'closed' ? 'South detour' : 'Via the gate'; }
